use super::*;
use nix::unistd::Uid;
use std::os::unix::fs::MetadataExt;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    time::{sleep, timeout},
};

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Profile {
    path: PathBuf,
    directory: [u64; 2],
    database: [u64; 2],
}

impl Profile {
    fn open(dir: &Path) -> Result<Self> {
        let path = dir.canonicalize()?;
        let directory = path.metadata()?;
        let database = path.join("pages.sqlite").symlink_metadata()?;
        ensure!(directory.is_dir() && database.is_file(), "Invalid profile");
        Ok(Self {
            path,
            directory: [directory.dev(), directory.ino()],
            database: [database.dev(), database.ino()],
        })
    }

    // A saved registration may predate a move. Live peers must still agree
    // on the current physical path, even while a previous alias resolves.
    fn owns(&self, saved: &Self) -> bool {
        self.directory == saved.directory
            && self.database == saved.database
            && (self.path == saved.path || rig_pages::profile_alias(&self.path, &saved.path))
    }

    pub(super) fn verify(&self, dir: &Path) -> Result<()> {
        ensure!(Self::open(dir)?.owns(self), "Wait profile changed");
        Ok(())
    }

    fn verify_live(&self, dir: &Path) -> Result<()> {
        ensure!(*self == Self::open(dir)?, "Wait profile changed");
        Ok(())
    }

    fn address(&self) -> String {
        format!("\0rig-wake-{}-{}", self.directory[0], self.directory[1])
    }

    fn handle(&self, request: Request) -> Result<Wait> {
        ensure!(request.profile == *self, "Wrong executor profile");
        self.verify_live(&self.path)?;
        let Request {
            worker,
            task,
            start,
            ..
        } = request;
        let files = Files::new(&self.path, &worker, &task)?;
        if let Some(start) = &start {
            register(&files, &worker, &task, start, Some(self.clone()))?;
        }
        ensure!(files.wait.try_exists()?, "Unknown wait");
        let w = load(&files.wait)?;
        ensure!(
            w.executor.as_ref().is_some_and(|owner| self.owns(owner)),
            "Not registered with this executor"
        );
        if let Some(start) = start {
            ensure!(w.coordinator == start.coordinator, "Coordinator changed");
        }
        Ok(w)
    }

    fn sweep(&self) -> Result<()> {
        self.verify_live(&self.path)?;
        for entry in fs::read_dir(&self.path)? {
            let path = entry?.path();
            if wait_record(&path) && self.check(&path).is_err() {
                eprintln!("Could not reconcile a wait");
            }
        }
        Ok(())
    }

    fn check(&self, path: &Path) -> Result<()> {
        let pending = |w: &Wait| {
            w.executor.as_ref().is_some_and(|owner| self.owns(owner))
                && matches!(w.state, State::Pending { .. })
        };
        let w = load(path)?;
        if !pending(&w) {
            return Ok(());
        }
        let files = Files::new(&self.path, &w.worker, &w.task)?;
        let lock = key_lock(&files)?;
        match lock.try_lock() {
            Ok(()) => (),
            Err(fs::TryLockError::WouldBlock) => return Ok(()),
            Err(e) => return Err(e.into()),
        }
        let mut current = load(path)?;
        if pending(&current) {
            current.advance(&files)?;
        }
        Ok(())
    }
}

// One bounded, half-closed JSON request per connection. No provider operations on the listener.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    profile: Profile,
    worker: String,
    task: String,
    start: Option<Start>,
}

fn peer(stream: &UnixStream) -> Result<()> {
    ensure!(
        stream.peer_cred()?.uid() == Uid::effective().as_raw(),
        "Wrong executor user"
    );
    Ok(())
}

async fn read<T: serde::de::DeserializeOwned>(stream: &mut UnixStream) -> Result<T> {
    let mut bytes = Vec::new();
    stream.take(65537).read_to_end(&mut bytes).await?;
    ensure!(bytes.len() <= 65536, "Oversize wake message");
    Ok(serde_json::from_slice(&bytes)?)
}

#[tokio::main(flavor = "current_thread")]
pub(super) async fn request(
    dir: &Path,
    worker: &str,
    task: &str,
    start: Option<Start>,
) -> Result<(i32, Value)> {
    let profile = Profile::open(dir)?;
    timeout(Duration::from_secs(4), async {
        let mut stream = UnixStream::connect(profile.address())
            .await
            .context("Cannot reach wait executor")?;
        peer(&stream)?;
        let request = Request {
            profile,
            worker: worker.into(),
            task: task.into(),
            start,
        };
        stream.write_all(&serde_json::to_vec(&request)?).await?;
        stream.shutdown().await?;
        let reply: Result<Wait, String> = read(&mut stream).await?;
        let wait = reply.map_err(anyhow::Error::msg)?;
        ensure!(
            wait.executor
                .as_ref()
                .is_some_and(|owner| request.profile.owns(owner))
                && wait.worker == worker
                && wait.task == task,
            "Wrong executor reply"
        );
        Ok((0, json!(wait)))
    })
    .await?
}

async fn exchange(profile: &Profile, mut stream: UnixStream) -> Result<()> {
    peer(&stream)?;
    let request = read(&mut stream).await?;
    let reply = profile.handle(request).map_err(|e| e.to_string());
    stream.write_all(&serde_json::to_vec(&reply)?).await?;
    Ok(())
}

pub(super) fn serve(dir: &Path, supervised: bool) -> Result<(i32, Value)> {
    let profile = Profile::open(dir)?;
    let owner = fs::File::open(&profile.path)?;
    owner
        .try_lock()
        .context("Cannot acquire wait executor lock")?;
    profile.verify_live(dir)?;
    // Runtime shutdown joins any blocking sweep left behind by an accept error.
    // Keep the directory lock until that work can no longer write.
    run_executor(profile, supervised)
}

#[tokio::main(flavor = "current_thread")]
async fn run_executor(profile: Profile, supervised: bool) -> Result<(i32, Value)> {
    let listener = UnixListener::bind(profile.address())?;
    let mut control = if supervised {
        use std::os::fd::AsFd;
        let fd = io::stdin().as_fd().try_clone_to_owned()?;
        let socket = std::os::unix::net::UnixStream::from(fd);
        socket.peer_addr()?;
        socket.set_nonblocking(true)?;
        let mut stream = UnixStream::from_std(socket)?;
        // No sweep or client admission until the parent accepts this startup.
        stream.write_all(b"1").await?;
        ensure!(stream.read_u8().await? == b'G', "Startup declined");
        Some(stream)
    } else {
        None
    };
    let shutdown = async {
        if let Some(stream) = &mut control {
            let _ = stream.read_u8().await;
            Ok((0, json!({"status":"stopped"})))
        } else {
            std::future::pending().await
        }
    };
    let polling = async {
        loop {
            let p = profile.clone();
            tokio::task::spawn_blocking(move || p.sweep()).await??;
            sleep(Duration::from_secs(1)).await;
        }
    };
    let accepting = async {
        loop {
            let (stream, _) = listener.accept().await?;
            let _ = timeout(Duration::from_secs(2), exchange(&profile, stream)).await;
        }
    };
    tokio::select! {
        biased;
        result = shutdown => result,
        result = polling => result,
        result = accepting => result,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};

    #[test]
    fn only_a_verified_move_preserves_wait_ownership() -> Result<()> {
        let home = tempfile::tempdir()?;
        let old = home.path().canonicalize()?.join("original");
        let moved = old.with_file_name("new location");
        fs::create_dir(&old)?;
        fs::write(old.join("pages.sqlite"), [])?;
        let owner = Profile::open(&old)?;
        fs::rename(&old, &moved)?;
        symlink(&moved, &old)?;
        assert!(owner.verify(&moved).is_err());

        let marker = moved.join(".rig-profile.json");
        fs::write(
            &marker,
            serde_json::to_vec(&json!({
                "version":1, "id":uuid()?, "aliases":[old], "inode":owner.directory[1].to_string()
            }))?,
        )?;
        fs::set_permissions(&marker, fs::Permissions::from_mode(0o600))?;
        owner.verify(&moved)?;
        assert!(owner.verify_live(&moved).is_err());
        let db = moved.join("pages.sqlite");
        fs::rename(&db, moved.join("first"))?;
        fs::write(&db, [])?;
        assert!(owner.verify(&moved).is_err());
        fs::rename(moved.join("first"), &db)?;
        owner.verify(&moved)?;
        fs::remove_file(&old)?;
        assert!(owner.verify(&moved).is_err());
        Ok(())
    }
}

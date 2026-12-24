//! A sandbox may write in its own conversation folder without reaching the
//! socket. Watch before scanning, and publish complete, numbered files only.
use super::*;
use crate::conversations::valid_uuid;
use rustix::{
    event::{PollFd, PollFlags, poll},
    fs::inotify,
    io::Errno,
};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    mem::MaybeUninit,
    os::{
        fd::{AsRawFd, OwnedFd},
        unix::fs::OpenOptionsExt,
    },
    path::{Path, PathBuf},
    sync::{Arc, mpsc},
    time::{Duration, Instant},
};

fn open_dir(path: &Path) -> Result<File> {
    Ok(File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
        .open(path)?)
}
fn open_file(path: &Path) -> std::io::Result<File> {
    let f = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    if !f.metadata()?.is_file() {
        return Err(std::io::Error::other("Expected regular file"));
    }
    Ok(f)
}

fn watch(fd: &OwnedFd, path: &Path) -> Result<i32> {
    use inotify::WatchFlags as W;
    Ok(inotify::add_watch(fd, path, W::MOVED_TO | W::ONLYDIR)?)
}
fn socket() -> Result<OwnedFd> {
    use inotify::CreateFlags as C;
    Ok(inotify::init(C::CLOEXEC | C::NONBLOCK)?)
}
fn publish(file: &Path, value: &impl Serialize) -> Result<File> {
    let dir = file.parent().unwrap();
    let parent = File::open(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut tmp, value)?;
    tmp.as_file().sync_all()?;
    tmp.persist(file).map_err(|e| e.error)?;
    Ok(parent)
}

pub(super) fn submit(cwd: &Path, request: &Request) -> Result<Value> {
    let fd = socket()?;
    watch(&fd, cwd)?;
    let path = cwd.join(format!(".rig-{}.request", request.id));
    let reply = path.with_extension("reply");
    let limit = Instant::now() + Duration::from_secs(120);
    // Once the rename succeeds Core may already be acting on the request.
    if let Err(error) = publish(&path, request)?.sync_all() {
        return Ok(json!({"pending":true,"message":format!(
            "Could not sync the request directory ({error}). Check conversation read or reuse the same --request-id."
        )}));
    }
    let result = (|| -> Result<Value> {
        let mut buf = [MaybeUninit::uninit(); 4096];
        loop {
            match open_file(&reply) {
                Ok(f) => {
                    let v: Value = serde_json::from_reader(f)?;
                    ensure!(
                        v["command"] == serde_json::to_value(&request.command)?,
                        "Request changed"
                    );
                    fs::remove_file(&reply)?;
                    return Ok(v["answer"].clone());
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                Err(e) => return Err(e.into()),
            }
            let wait = limit.saturating_duration_since(Instant::now()).try_into()?;
            ensure!(poll(&mut [PollFd::new(&fd, PollFlags::IN)], Some(&wait))? > 0);
            let mut events = inotify::Reader::new(&fd, &mut buf);
            while events.next().is_ok() {}
        }
    })();
    Ok(result.unwrap_or_else(|_| json!({"pending":true,"kept":true})))
}

pub(crate) struct Mailboxes {
    fd: OwnedFd,
    keys: HashMap<i32, String>,
    queued: HashSet<String>,
    work: mpsc::Sender<String>,
}

impl Mailboxes {
    pub fn start(store: Arc<CoreStore>) -> Result<Self> {
        let fd = socket()?;
        let (work, rx) = mpsc::channel::<String>();
        std::thread::Builder::new()
            .name("agent commands".into())
            .spawn(move || {
                while let Ok(key) = rx.recv() {
                    if let Err(e) = scan(&store, &key) {
                        eprintln!("Rig command folder: {e}")
                    }
                }
            })?;
        Ok(Self {
            fd,
            keys: HashMap::new(),
            queued: HashSet::new(),
            work,
        })
    }

    pub fn add(&mut self, key: &str, dir: &Path) -> Result<()> {
        if !dir.is_dir() {
            return Ok(());
        }
        let handle = open_dir(dir)?;
        let wd = watch(&self.fd, &pinned(&handle))?;
        self.keys.insert(wd, key.to_owned());
        self.queued.insert(key.to_owned());
        Ok(())
    }

    pub fn collect(&mut self, live: &Live) -> Result<()> {
        let mut buf = [MaybeUninit::uninit(); 8192];
        let mut events = inotify::Reader::new(&self.fd, &mut buf);
        loop {
            match events.next() {
                Ok(e) if e.wd() < 0 => self.queued.extend(self.keys.values().cloned()),
                Ok(e)
                    if e.file_name()
                        .is_some_and(|n| n.to_bytes().ends_with(b".request")) =>
                {
                    if let Some(key) = self.keys.get(&e.wd()) {
                        self.queued.insert(key.clone());
                    }
                }
                Ok(_) => (),
                Err(Errno::AGAIN) => break,
                Err(e) => return Err(e.into()),
            }
        }
        self.queued.retain(|key| {
            live.watch(key) != Watch::Current || self.work.send(key.clone()).is_err()
        });
        Ok(())
    }
}

// The parent is owned by Rig. Pin the conversation directory and open only
// regular, non-link entries. Rename replaces a directory entry, never its target.
fn pinned(dir: &File) -> PathBuf {
    PathBuf::from(format!("/proc/self/fd/{}", dir.as_raw_fd()))
}

fn scan(store: &CoreStore, key: &str) -> Result<()> {
    let dir = open_dir(
        &store
            .reader
            .path
            .parent()
            .unwrap()
            .join("conversations")
            .join(key),
    )?;
    let mut batch = vec![];
    for entry in fs::read_dir(pinned(&dir))? {
        let path = entry?.path();
        let Some(id) = path
            .file_name()
            .and_then(|x| x.to_str())
            .and_then(|x| x.strip_prefix(".rig-"))
            .and_then(|x| x.strip_suffix(".request"))
            .filter(|s| valid_uuid(s))
        else {
            continue;
        };
        let Some(req) = open_file(&path)
            .ok()
            .and_then(|f| serde_json::from_reader::<_, Request>(f).ok())
        else {
            continue;
        };
        if req.rig == key && req.id == id {
            batch.push((req, path));
        }
    }
    batch.sort_by_key(|(req, _)| req.created);
    for (req, path) in batch {
        let answer = match req.execute(store, &mut store.writer()?.0) {
            Ok(value) => value,
            Err(e) if e.is::<Refusal>() => json!({"error":e.to_string()}),
            Err(e) => return Err(e),
        };
        publish(
            &path.with_extension("reply"),
            &json!({"answer":answer,"command":req.command}),
        )?
        .sync_all()?;
        fs::remove_file(path)?;
    }
    Ok(())
}

// Only the verifier receives SCM_RIGHTS. Even rejecting and dropping an
// untrusted descriptor in Core could release process-wide SQLite locks.
use super::*;
use rustix::net::{
    RecvAncillaryBuffer, RecvAncillaryMessage, RecvFlags, ReturnFlags, recv, recvmsg,
};
use std::{
    io::IoSliceMut,
    mem::MaybeUninit,
    os::{
        fd::AsFd,
        unix::fs::{FileExt, MetadataExt},
    },
    process::Stdio,
};
use tokio::io::Interest;

pub type Identity = [u64; 2];

// Created once under the owner lock. Read projections remain available
// when the profile grants no write access.
pub(super) fn grant(profile: &Path) -> Result<Identity> {
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    let dir = profile.join(".control");
    fs::DirBuilder::new()
        .mode(0o700)
        .recursive(true)
        .create(&dir)?;
    let owned = |m: &fs::Metadata| m.uid() == rustix::process::geteuid().as_raw();
    let folder = dir.symlink_metadata()?;
    ensure!(folder.is_dir() && owned(&folder) && folder.mode() & 0o777 == 0o700);
    let file = fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
        .mode(0o600)
        .open(dir.join("write"))?;
    let meta = file.metadata()?;
    ensure!(meta.is_file() && owned(&meta) && meta.nlink() == 1 && meta.mode() & 0o077 == 0);
    Ok([meta.dev(), meta.ino()])
}

pub(crate) fn verify(database: Identity, grant: Option<Identity>) -> Result<()> {
    let mut byte = [0];
    let mut space = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(2))];
    let mut control = RecvAncillaryBuffer::new(&mut space);
    let msg = recvmsg(
        io::stdin(),
        &mut [IoSliceMut::new(&mut byte)],
        &mut control,
        RecvFlags::CMSG_CLOEXEC,
    )?;
    ensure!(msg.bytes == 1 && byte == *b"R" && !msg.flags.contains(ReturnFlags::CTRUNC));
    let mut messages = control.drain();
    let Some(RecvAncillaryMessage::ScmRights(mut files)) = messages.next() else {
        anyhow::bail!("Missing read proof")
    };
    let file = fs::File::from(files.next().context("Missing database")?);
    let meta = file.metadata()?;
    ensure!(meta.is_file() && meta.nlink() == 1 && [meta.dev(), meta.ino()] == database);
    if let Some(expected) = grant {
        use rustix::fs::{OFlags, fcntl_getfl};
        let proof = fs::File::from(files.next().context("Missing write grant")?);
        let grant = proof.metadata()?;
        ensure!(
            [grant.dev(), grant.ino()] == expected && fcntl_getfl(&proof)?.contains(OFlags::RDWR),
            "Expected writable grant"
        );
    }
    ensure!(files.next().is_none() && messages.next().is_none());
    file.read_exact_at(&mut byte, 0)?;
    Ok(())
}

pub(super) async fn admit(
    stream: &mut UnixStream,
    database: Identity,
    grant: Option<Identity>,
    window: bool,
) -> Result<()> {
    // Peek without a control buffer. Leave the rights queued for the child.
    let n = timeout(
        Duration::from_secs(2),
        stream.async_io(Interest::READABLE, || {
            recv(&*stream, &mut [0u8][..], RecvFlags::PEEK)
                .map(|(_, n)| n)
                .map_err(Into::into)
        }),
    )
    .await??;
    ensure!(n == 1);
    let mut child = tokio::process::Command::new("/proc/self/exe")
        .env_clear()
        .arg("verify-read")
        .args(
            database
                .into_iter()
                .chain(grant.into_iter().flatten())
                .map(|n| n.to_string()),
        )
        .stdin(Stdio::from(stream.as_fd().try_clone_to_owned()?))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let status = match timeout(Duration::from_secs(1), child.wait()).await {
        Ok(result) => result?,
        Err(e) => {
            child.kill().await?;
            return Err(e.into());
        }
    };
    ensure!(
        status.success()
            && (window || timeout(Duration::from_secs(2), stream.read(&mut [0])).await?? == 0)
    );
    Ok(())
}

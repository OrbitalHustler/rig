// Only the verifier receives SCM_RIGHTS. Even rejecting and dropping an
// untrusted descriptor in Core could release process-wide SQLite locks.
use super::*;
use rustix::net::{
    RecvAncillaryBuffer, RecvAncillaryMessage, RecvFlags, ReturnFlags, SendAncillaryBuffer,
    SendAncillaryMessage, SendFlags, recv, recvmsg, sendmsg,
};
use std::{
    io::{IoSlice, IoSliceMut},
    mem::MaybeUninit,
    os::{fd::AsFd, unix::fs::FileExt},
    process::Stdio,
};
use tokio::io::Interest;

pub(super) async fn prove(stream: &mut UnixStream, file: &fs::File) -> Result<()> {
    let mut space = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(1))];
    let mut control = SendAncillaryBuffer::new(&mut space);
    let files = [file.as_fd()];
    ensure!(control.push(SendAncillaryMessage::ScmRights(&files)));
    ensure!(
        sendmsg(
            &*stream,
            &[IoSlice::new(b"R")],
            &mut control,
            SendFlags::NOSIGNAL
        )? == 1
    );
    stream.shutdown().await?;
    Ok(())
}

pub(crate) fn verify(database: [u64; 2]) -> Result<()> {
    let mut byte = [0];
    let mut space = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(1))];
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
    ensure!(files.next().is_none() && messages.next().is_none());
    let meta = file.metadata()?;
    ensure!(meta.is_file() && meta.nlink() == 1 && [meta.dev(), meta.ino()] == database);
    file.read_exact_at(&mut byte, 0)?;
    Ok(())
}

pub(super) async fn admit(stream: &mut UnixStream, database: [u64; 2]) -> Result<()> {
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
        .args(database.map(|n| n.to_string()))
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
        status.success() && timeout(Duration::from_secs(2), stream.read(&mut [0])).await?? == 0
    );
    Ok(())
}

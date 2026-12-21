// A menu belongs to one admitted process. It has no mechanism for stopping a peer.
use super::{Owner, Session};
use ksni::{Icon, MenuItem, ToolTip, Tray, TrayMethods, menu::StandardItem};
use std::{fs::File, os::fd::IntoRawFd, time::Duration};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub(super) fn start(owner: &Owner, stop: &CancellationToken, session: &Session) {
    if std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none_or(|s| s.is_empty()) {
        return;
    }
    let owner = owner.clone();
    let stop = stop.clone();
    let session = session.clone();
    // Neither watcher registration nor notification may hold up Core.
    tokio::spawn(async move {
        let (quit, mut requests) = mpsc::channel(1);
        let tray = CoreTray {
            pending: false,
            stop: stop.clone(),
            quit,
            refused: None,
            icons: icons(),
        };
        // Wait for confirmed registration. Treating a missing watcher as
        // success can miss its arrival between registration and subscription.
        const INITIAL: Duration = Duration::from_millis(250);
        let mut delay = INITIAL;
        let handle = loop {
            match tray.clone().disable_dbus_name(true).spawn().await {
                Ok(handle) => break handle,
                Err(error) => {
                    if delay == INITIAL {
                        eprintln!("Rig Core tray unavailable, retrying: {error}");
                    }
                    tokio::time::sleep(delay).await;
                    delay = (delay * 2).min(Duration::from_secs(15));
                }
            }
        };
        while !stop.is_cancelled() {
            let result = tokio::select! {
                biased;
                _ = stop.cancelled() => break,
                result = async {
                    requests.recv().await;
                    quit_session(&owner, &session).await
                } => result,
            };
            match result {
                Ok(lock) => {
                    // Retain the lock through process exit, including storage drain.
                    let _ = lock.into_raw_fd();
                    stop.cancel();
                }
                Err(error) => {
                    eprintln!("Quit refused: {error}");
                    handle
                        .update(|tray| {
                            tray.pending = false;
                            tray.refused =
                                Some("Could not close Rig safely. Check the editor and retry.");
                        })
                        .await;
                }
            }
        }
        handle.update(|_| ()).await;
    });
}

async fn quit_session(owner: &Owner, session: &Session) -> anyhow::Result<File> {
    let lock = File::open(session.root())?;
    loop {
        match lock.try_lock() {
            Ok(()) => break,
            Err(std::fs::TryLockError::WouldBlock) => {
                tokio::time::sleep(Duration::from_millis(30)).await
            }
            Err(error) => return Err(error.into()),
        }
    }
    let profile = &owner.profile.path;
    owner.verify(i32::try_from(std::process::id()).ok(), &owner.profile)?;
    let mut helper = tokio::process::Command::new(session.tree.join("launcher"));
    helper
        .arg("close")
        .arg(profile)
        .arg(owner.pid.to_string())
        .kill_on_drop(true);
    // A surviving helper may only address this session. Keep the same
    // lock description across exec, even if Core dies during the probe.
    let inherited = lock.try_clone()?;
    // SAFETY: only fcntl on an owned descriptor between fork and exec.
    unsafe {
        helper.pre_exec(move || {
            rustix::io::fcntl_setfd(&inherited, rustix::io::FdFlags::empty()).map_err(Into::into)
        });
    }
    anyhow::ensure!(
        helper.status().await?.success(),
        "Editor veto or unconfirmed close"
    );
    publish_quit(profile, |dir| File::open(dir)?.sync_all())?;
    Ok(lock)
}

fn publish_quit(
    profile: &std::path::Path,
    sync: impl FnOnce(&std::path::Path) -> std::io::Result<()>,
) -> anyhow::Result<()> {
    use std::io::Write;
    let mut marker = tempfile::NamedTempFile::new_in(profile)?;
    marker.write_all(rig_pages::uuid()?.as_bytes())?;
    marker.as_file().sync_all()?;
    marker.persist(profile.join(".core-quit"))?;
    // The new generation is visible at rename. A directory sync error can
    // affect durability but cannot leave the old owner running on that token.
    if let Err(error) = sync(profile) {
        eprintln!("Quit accepted. Could not confirm marker durability: {error}");
    }
    Ok(())
}

#[derive(Clone)]
struct CoreTray {
    stop: CancellationToken,
    quit: mpsc::Sender<()>,
    pending: bool,
    refused: Option<&'static str>,
    icons: Vec<Icon>,
}

impl CoreTray {
    fn request_quit(&mut self) {
        if !self.pending && !self.stop.is_cancelled() {
            self.pending = self.quit.try_send(()).is_ok();
            self.refused = None;
        }
    }
}

impl Tray for CoreTray {
    const MENU_ON_ACTIVATE: bool = true;

    fn id(&self) -> String {
        "rig-core".into()
    }

    fn title(&self) -> String {
        "Rig Core".into()
    }

    fn tool_tip(&self) -> ToolTip {
        ToolTip {
            title: self.title(),
            description: if self.stop.is_cancelled() || self.pending {
                "Stopping… Finishing current work."
            } else {
                self.refused.unwrap_or("Running in the background")
            }
            .into(),
            ..Default::default()
        }
    }

    fn icon_pixmap(&self) -> Vec<Icon> {
        let mut icons = self.icons.clone();
        if self.stop.is_cancelled() || self.pending {
            // Exchange blue and red to turn the Rig mark amber.
            for pixel in icons
                .iter_mut()
                .flat_map(|icon| icon.data.chunks_exact_mut(4))
            {
                pixel.swap(1, 3);
            }
        }
        icons
    }

    fn menu(&self) -> Vec<MenuItem<Self>> {
        let stopping = self.stop.is_cancelled() || self.pending;
        vec![
            StandardItem {
                label: if stopping {
                    "Stopping Rig Core…"
                } else if self.refused.is_some() {
                    "Retry Quit Rig Core"
                } else {
                    "Quit Rig Core"
                }
                .into(),
                enabled: !stopping,
                activate: Box::new(Self::request_quit),
                ..Default::default()
            }
            .into(),
        ]
    }
}

fn icons() -> Vec<Icon> {
    let mark = image::load_from_memory(include_bytes!("../../desktop/rig.png")).expect("Rig mark");
    [16, 22, 24, 32, 48, 64]
        .into_iter()
        .map(|size| {
            let mut data = mark.thumbnail_exact(size, size).into_rgba8().into_vec();
            for pixel in data.chunks_exact_mut(4) {
                pixel.rotate_right(1); // SNI uses network-order ARGB.
            }
            Icon {
                width: size as i32,
                height: size as i32,
                data,
            }
        })
        .collect()
}

#[test]
fn quit_follows_visible_generation_even_if_sync_fails() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let profile = dir.path();
    let marker = profile.join(".core-quit");
    publish_quit(profile, |_| Err(std::io::Error::other("sync failed")))?;
    assert!(rig_pages::valid_uuid(&std::fs::read_to_string(&marker)?));
    Ok(())
}

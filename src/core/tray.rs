// A menu belongs to one admitted process. It has no mechanism for stopping a peer.
use super::Owner;
use ksni::{Icon, MenuItem, ToolTip, Tray, TrayMethods, menu::StandardItem};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

pub(super) fn start(owner: &Owner, stop: &CancellationToken, quit: &CancellationToken) {
    if std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none_or(|s| s.is_empty()) {
        return;
    }
    let owner = owner.clone();
    let stop = stop.clone();
    let quit = quit.clone();
    // Neither watcher registration nor notification may hold up Core.
    tokio::spawn(async move {
        let tray = CoreTray {
            owner,
            stop: stop.clone(),
            quit,
            refused: None,
            icons: icons(),
        };
        // Wait for confirmed registration. Treating a missing watcher as
        // success can miss its arrival between registration and subscription.
        const INITIAL: Duration = Duration::from_millis(250);
        let mut delay = INITIAL;
        loop {
            match tray.clone().disable_dbus_name(true).spawn().await {
                Ok(handle) => {
                    stop.cancelled().await;
                    handle.update(|_| ()).await;
                    break;
                }
                Err(error) => {
                    if delay == INITIAL {
                        eprintln!("Rig Core tray unavailable, retrying: {error}");
                    }
                    tokio::time::sleep(delay).await;
                    delay = (delay * 2).min(Duration::from_secs(15));
                }
            }
        }
    });
}

#[derive(Clone)]
struct CoreTray {
    owner: Owner,
    stop: CancellationToken,
    quit: CancellationToken,
    refused: Option<&'static str>,
    icons: Vec<Icon>,
}

impl CoreTray {
    // Publish before closing admission so pending opens can observe this
    // decision even after Core exits. A fresh open sees the new generation.
    fn record_quit(&self) -> anyhow::Result<()> {
        use std::io::Write;
        let profile = &self.owner.profile.path;
        let mut marker = tempfile::NamedTempFile::new_in(profile)?;
        marker.write_all(rig_pages::uuid()?.as_bytes())?;
        marker.as_file().sync_all()?;
        marker.persist(profile.join(".core-quit"))?;
        Ok(())
    }

    fn request_quit(&mut self) {
        if self.stop.is_cancelled() {
            return;
        }
        let pid = i32::try_from(std::process::id()).ok();
        if self.owner.verify(pid, &self.owner.profile).is_err() {
            self.refused = Some("Could not verify the profile owner. Quit refused.");
        } else if self.record_quit().is_err() {
            self.refused = Some("Could not record quit in the profile. Quit refused.");
        } else {
            self.quit.cancel();
            self.stop.cancel();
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
            description: if self.stop.is_cancelled() {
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
        if self.stop.is_cancelled() {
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
        let stopping = self.stop.is_cancelled();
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

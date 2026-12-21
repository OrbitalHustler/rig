fn main() -> anyhow::Result<()> {
    match std::env::args_os()
        .nth(1)
        .as_deref()
        .and_then(|s| s.to_str())
    {
        Some("serve" | "--sidebar" | "verify-read" | "verify-write") => {
            rig_pages::install_cli_diagnostics();
            std::process::exit(rig::core_main())
        }
        // Client helpers own their output, including the bridge's JSON lines.
        _ => rig_pages::desktop(),
    }
}

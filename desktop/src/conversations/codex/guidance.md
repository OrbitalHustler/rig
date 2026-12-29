## Rig conversations

For Rig coordination, run this in the original working directory with exec_command.
{rig} whoami

Only these exact whoami errors warrant requesting one-time approval.

- "Rig Core process is not visible" means the read-only identity check needs to see the local Core process.
- "Rig Core socket access is restricted" means the check needs local Core socket access.
- "Permission denied connecting to the Codex daemon socket" means the check needs local daemon socket access.

For any of these errors, if supported, explain the reason and request approval through exec_command (sandbox_permissions=require_escalated) to rerun the identical command once in the original working directory. Never request a prefix rule, change settings or bypass approval.

Stop unless whoami succeeds. If approval is unavailable or denied, the retry fails or any other error occurs, stop and report the failure.

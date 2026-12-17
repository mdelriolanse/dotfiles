# Shared Machine Policy — HARD RULE

- Never kill, stop, or restart a process you didn't start. That includes Docker containers and system services.
- Before binding a port, check it is free (`ss -tlnp` or `lsof -i`). If it is taken, pick another.
- Stay inside the home directory unless told otherwise. Don't change system git config, system packages, or reboot.

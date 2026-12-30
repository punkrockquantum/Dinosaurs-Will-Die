#!/bin/sh
# Opened by double-click. Fetches the current installer, so an old download still works.
script=$(curl -fsSL --retry 3 "__URL__/install.sh") && sh -c "$script"
result=$?
if [ "$result" -ne 0 ]; then
    echo "The Playbook was not installed. The message above says why."
    if [ -z "${PLAYBOOK_UNATTENDED:-}" ]; then
        printf 'Press Return to close.'
        read -r _
    fi
fi
exit "$result"

#!/bin/sh
# Installs uv (if missing) and the Account Playbook for the current user. No administrator rights needed.
set -eu

# A function, so a download that stops halfway runs nothing.
main() {
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT

    bin="$HOME/.local/bin"
    if command -v uv >/dev/null 2>&1; then
        uv=$(command -v uv)
        echo "uv is already installed."
    elif [ -x "$bin/uv" ]; then
        uv="$bin/uv"
        echo "uv is already installed."
    else
        echo "Installing uv __UV_VERSION__..."
        case "$(uname -s)-$(uname -m)" in
            Darwin-arm64) name=uv-aarch64-apple-darwin; sum=__SHA_uv-aarch64-apple-darwin.tar.gz__ ;;
            Darwin-x86_64) name=uv-x86_64-apple-darwin; sum=__SHA_uv-x86_64-apple-darwin.tar.gz__ ;;
            Linux-x86_64) name=uv-x86_64-unknown-linux-gnu; sum=__SHA_uv-x86_64-unknown-linux-gnu.tar.gz__ ;;
            Linux-aarch64) name=uv-aarch64-unknown-linux-gnu; sum=__SHA_uv-aarch64-unknown-linux-gnu.tar.gz__ ;;
            *) fail "This kind of computer ($(uname -s) $(uname -m)) is not supported." ;;
        esac
        fetch "__UV_URL__/$name.tar.gz" uv.tar.gz "$sum"
        tar -xzf "$work/uv.tar.gz" -C "$work"
        mkdir -p "$bin"
        cp "$work/$name/uv" "$work/$name/uvx" "$bin/"
        uv="$bin/uv"
    fi

    echo "Installing the Account Playbook..."
    fetch "__URL__/download/__WHEEL__" "__WHEEL__" __WHEEL_SHA__
    fetch "__URL__/download/constraints.txt" constraints.txt __CONSTRAINTS_SHA__
    "$uv" tool install --force --python 3.12 --constraints "$work/constraints.txt" "$work/__WHEEL__"
    "$uv" tool update-shell >/dev/null 2>&1 || true # Only for typing `playbook`; the shortcut does not need it.
    app="$("$uv" tool dir --bin)/playbook"

    if [ "$(uname -s)" = Darwin ]; then
        mkdir -p "$HOME/Desktop"
        printf '#!/bin/sh\nexec "%s" demo --open\n' "$app" >"$HOME/Desktop/Account Playbook.command"
        printf '#!/bin/sh\nexec "%s" helper\n' "$app" >"$HOME/Desktop/Playbook Helper.command"
        chmod +x "$HOME/Desktop/Account Playbook.command" "$HOME/Desktop/Playbook Helper.command"
        where="your desktop"
    else
        menu="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
        mkdir -p "$menu"
        printf '[Desktop Entry]\nType=Application\nName=Account Playbook\nExec="%s" demo --open\nTerminal=true\nCategories=Office;\n' "$app" >"$menu/account-playbook.desktop"
        printf '[Desktop Entry]\nType=Application\nName=Playbook Helper\nExec="%s" helper\nTerminal=true\nCategories=Office;\n' "$app" >"$menu/playbook-helper.desktop"
        where="your applications menu"
    fi
    echo
    echo "Done. Open \"Account Playbook\" from $where at any time."
    echo "\"Playbook Helper\" connects Claude and other tools to the Playbook in your browser."
    if [ -z "${PLAYBOOK_UNATTENDED:-}" ]; then
        rm -rf "$work"
        exec "$app" demo --open
    fi
}

fail() {
    echo "$1" >&2
    exit 1
}

fetch() { # url name sha256
    curl -fsSL --retry 3 "$1" -o "$work/$2" || fail "Could not download $2. Check your connection and try again."
    if command -v sha256sum >/dev/null 2>&1; then
        actual=$(sha256sum "$work/$2")
    else
        actual=$(shasum -a 256 "$work/$2")
    fi
    [ "${actual%% *}" = "$3" ] || fail "$2 did not match its checksum, so nothing was installed from it."
}

main

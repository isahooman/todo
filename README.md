<h1 align="center">
  <br>Pond Todo<br>
</h1>
<p align="center">
  A self-hosted todo web application
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/github/package-json/v/isahooman/todo">
  <img alt="License" src="https://img.shields.io/badge/license-GPL--3.0-blue">
  <img alt="Runtime" src="https://img.shields.io/badge/runtime-Bun-black">
</p>
<br>
<h2 align="center">Table of Contents</h2>

- [Key Features](#key-features)
- [Getting Started](#getting-started)
    - [Installation Guide](#installation-guide)
        - [Linux](#linux-command-line-installation)
        - [Windows 10/11](#windows-1011-gui--command-line)
    - [Configuration](#configuration)
    - [Scripts](#scripts)
- [Project Layout](#project-layout)
- [License](#license)

## Key Features

- Use as a guest or with OIDC
- Projects and teams
    - Organize todos into projects
    - Share with teams or read-only view links
- Live updates
    - Changes sync instantly
- Markdown in todo descriptions
- SQLite or Postgres storage
- Trash with automatic cleanup after 7 days

# Getting Started

## Installation Guide

Pond Todo runs on [Bun](https://bun.sh) 1.0 or newer. It can be installed by using the following instructions.
<br><br>

### Linux Command Line Installation

1. **Installing prerequisites:**

    - Debian/Ubuntu: `sudo apt install git curl unzip`
    - Fedora/CentOS: `sudo dnf install git curl unzip`
    - Arch Linux: `sudo pacman -S git curl unzip`
    - openSUSE: `sudo zypper install git curl unzip`

    Then install Bun:

    ```bash
    curl -fsSL https://bun.sh/install | bash
    ```

    Restart your shell afterwards so `bun` is on your `PATH`.

2. **Clone the GitHub repository**

    ```bash
    git clone https://github.com/isahooman/todo.git
    cd todo
    ```

3. **Install dependencies**

    ```bash
    bun install
    ```

4. **Configuring Pond Todo**

    Copy the example environment file and fill it in. See [Configuration](#configuration).

    ```bash
    cp .env.example .env
    nano .env
    ```

5. **You're now ready to run Pond Todo**

    ```bash
    bun run start
    ```

    The server listens on port `17000` by default. For development with hot reload, use `bun run dev`.

6. **(Optional) Run it as a service**

    ```bash
    bun run service
    ```

    This builds the app and sets it up to start automatically when your computer boots. It will ask for your password.

    - systemd: `systemctl status pond-todo`, logs with `journalctl -u pond-todo -f`
    - OpenRC: `rc-service pond-todo status`, logs in `/var/log/pond-todo.log`

<br><br>

### Windows 10/11 GUI + Command Line

1. **Install Git and Bun**

    - [Git for Windows](https://git-scm.com/download/win)
    - [Bun](https://bun.sh)

    ```powershell
    winget install Git.Git
    powershell -c "irm bun.sh/install.ps1 | iex"
    ```

    Restart your terminal afterwards so `git` and `bun` are on your `PATH`.

2. **Download the repository**

    Either clone it:

    ```powershell
    git clone https://github.com/isahooman/todo.git
    cd todo
    ```

    Or download the [zip file](https://github.com/isahooman/todo/archive/refs/heads/main.zip) and extract it to a location of your choice:

    ```powershell
    curl.exe -L -o todo.zip https://github.com/isahooman/todo/archive/main.zip
    tar -xf todo.zip
    cd todo-main
    ```

3. **Install dependencies**

    ```powershell
    bun install
    ```

4. **Configuring Pond Todo**

    Copy the example environment file and fill it in. See [Configuration](#configuration).

    ```powershell
    copy .env.example .env
    notepad .env
    ```

5. **You're now ready to run Pond Todo**

    ```powershell
    bun run start
    ```

    The server listens on port `17000` by default. For development with hot reload, use `bun run dev`.

6. **(Optional) Run it as a service**

    ```powershell
    bun run service:windows
    ```

    This builds the app and sets it up to start automatically when your computer boots. Windows will ask you to approve administrator access.

    - Status: `Get-ScheduledTask -TaskName pond-todo`
    - Logs: `server\data\pond-todo.log`

<br><br>

## Configuration

Settings are read from environment variables in `.env`. Anything commented out in [.env.example](./.env.example) is optional.

### Server

| Variable   | Default        | Description                   |
| ---------- | -------------- | ----------------------------- |
| `NODE_ENV` | `production`   | `development` or `production` |
| `PORT`     | `17000`        | Port the server listens on    |
| `HOST`     | all interfaces | Address the server binds to   |

### Database

| Variable         | Default                  | Description                                                   |
| ---------------- | ------------------------ | ------------------------------------------------------------- |
| `DATABASE_URL`   | built-in SQLite database | Set a `postgres://` link to use Postgres instead              |
| `DB_POOL_MAX`    | `10`                     | Max Postgres connections per instance                         |
| `CLUSTER_EVENTS` | `false`                  | Share live updates between multiple instances (Postgres only) |

Without `DATABASE_URL`, data is stored in `server/data/todo.db`.

### OIDC login

| Variable                        | Description                                                                                  |
| ------------------------------- | -------------------------------------------------------------------------------------------- |
| `OIDC_ISSUER`                   | Issuer URL of your provider                                                                  |
| `OIDC_CLIENT_ID`                | Client ID                                                                                    |
| `OIDC_CLIENT_SECRET`            | Client secret                                                                                |
| `OIDC_REDIRECT_URI`             | Callback URL registered with the provider, e.g. `https://todo.example.com/api/auth/callback` |
| `OIDC_POST_LOGOUT_REDIRECT_URI` | Where users land after logout (register it with the provider too)                            |
| `OIDC_ACCOUNT_URL`              | Link to the provider's account page                                                          |

<br><br>

## Scripts

| Command                   | Description                                             |
| ------------------------- | ------------------------------------------------------- |
| `bun run start`           | Start the server in production mode                     |
| `bun run dev`             | Start the server in development mode with hot reload    |
| `bun run build`           | Build the client bundle into `dist`                     |
| `bun run migrate`         | Run database migrations                                 |
| `bun run import:sqlite`   | Import a legacy SQLite database                         |
| `bun run service`         | Install and start Pond Todo as a systemd/OpenRC service |
| `bun run service:windows` | Install and start Pond Todo as a Windows startup task   |
| `bun run check`           | Format with Prettier and lint with ESLint               |

<br><br>

## Project Layout

```
client/    Browser app (scripts, styles, service worker)
server/    HTTP routes, WebSocket server, services, migrations
shared/    Code used by both client and server
dev/       Development notes
```

## License

Released under the [GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.html) license.

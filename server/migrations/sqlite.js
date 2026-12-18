export const MIGRATIONS = [
  {
    id: '001_baseline',
    description: 'Create the schema (matches Postgres after 007_unescape_notes)',
    async up(d) {
      await d.exec(`
                CREATE TABLE teams (
                    id          TEXT PRIMARY KEY,
                    name        TEXT NOT NULL,
                    scope       TEXT NOT NULL DEFAULT 'full',
                    created_by  TEXT NOT NULL,
                    created_at  TEXT NOT NULL
                ) STRICT;

                CREATE TABLE projects (
                    id          TEXT PRIMARY KEY,
                    owner       TEXT NOT NULL,
                    name        TEXT NOT NULL,
                    created_at  TEXT NOT NULL,
                    updated_at  TEXT,
                    restored_at TEXT,
                    deleted_at  TEXT,
                    deleted_by  TEXT,
                    team_id     TEXT REFERENCES teams(id)
                ) STRICT;

                CREATE TABLE groups (
                    id          TEXT PRIMARY KEY,
                    project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    name        TEXT NOT NULL,
                    created_by  TEXT,
                    created_at  TEXT,
                    sort_order  INTEGER NOT NULL DEFAULT 0
                ) STRICT;

                CREATE TABLE todos (
                    id                TEXT PRIMARY KEY,
                    group_id          TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
                    name              TEXT NOT NULL,
                    notes             TEXT,
                    priority          TEXT,
                    progress          TEXT NOT NULL DEFAULT 'todo',
                    created_by        TEXT,
                    created_at        TEXT,
                    status_changed_at TEXT,
                    updated_by        TEXT,
                    updated_at        TEXT,
                    sort_order        INTEGER NOT NULL DEFAULT 0
                ) STRICT;

                CREATE TABLE users (
                    id                  TEXT PRIMARY KEY,
                    email               TEXT,
                    name                TEXT,
                    given_name          TEXT,
                    preferred_username  TEXT,
                    picture             TEXT,
                    metadata            TEXT,
                    created_at          TEXT
                ) STRICT;

                CREATE TABLE project_views (
                    token       TEXT PRIMARY KEY,
                    project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    created_by  TEXT NOT NULL,
                    created_at  TEXT NOT NULL,
                    expires_at  TEXT,
                    max_uses    INTEGER,
                    use_count   INTEGER NOT NULL DEFAULT 0
                ) STRICT;

                CREATE TABLE sessions (
                    token       TEXT PRIMARY KEY,
                    user_id     TEXT,
                    expires_at  TEXT
                ) STRICT;

                CREATE TABLE team_members (
                    team_id   TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
                    user_id   TEXT NOT NULL,
                    role      TEXT NOT NULL DEFAULT 'member',
                    joined_at TEXT NOT NULL,
                    PRIMARY KEY (team_id, user_id)
                ) STRICT;

                CREATE TABLE team_invites (
                    id         TEXT PRIMARY KEY,
                    team_id    TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
                    email      TEXT NOT NULL,
                    invited_by TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    status     TEXT NOT NULL DEFAULT 'pending'
                ) STRICT;

                CREATE INDEX idx_groups_project_order ON groups(project_id, sort_order);
                CREATE INDEX idx_todos_group_order ON todos(group_id, sort_order);
                CREATE INDEX idx_projects_team ON projects(team_id);
                CREATE INDEX idx_projects_team_live ON projects(team_id, created_at) WHERE deleted_at IS NULL;
                CREATE INDEX idx_projects_team_trash ON projects(team_id, deleted_at) WHERE deleted_at IS NOT NULL;
                CREATE INDEX idx_views_project ON project_views(project_id);
                CREATE INDEX idx_users_email ON users(email);
                CREATE INDEX idx_team_members_user ON team_members(user_id);
                CREATE INDEX idx_team_invites_email ON team_invites(email);
                CREATE INDEX idx_team_invites_team ON team_invites(team_id);
                CREATE UNIQUE INDEX idx_team_invites_pending ON team_invites(team_id, email) WHERE status = 'pending';
                CREATE UNIQUE INDEX idx_teams_personal ON teams(created_by) WHERE scope = 'user';
            `);
    },
  },
];

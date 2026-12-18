const SCHEMA_DDL = `
    CREATE TABLE IF NOT EXISTS projects (
        id          TEXT PRIMARY KEY,
        owner       TEXT NOT NULL,
        name        TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        updated_at  TEXT,
        restored_at TEXT,
        deleted_at  TEXT,
        deleted_by  TEXT,
        team_id     TEXT
    );

    CREATE TABLE IF NOT EXISTS groups (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        created_by  TEXT,
        created_at  TEXT,
        sort_order  INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS todos (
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
    );

    CREATE TABLE IF NOT EXISTS users (
        id                  TEXT PRIMARY KEY,
        email               TEXT,
        name                TEXT,
        given_name          TEXT,
        preferred_username  TEXT,
        picture             TEXT,
        metadata            TEXT,
        created_at          TEXT
    );

    CREATE TABLE IF NOT EXISTS project_views (
        token       TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        created_by  TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        expires_at  BIGINT,
        max_uses    INTEGER,
        use_count   INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sessions (
        token       TEXT PRIMARY KEY,
        user_id     TEXT,
        expires_at  BIGINT
    );

    CREATE TABLE IF NOT EXISTS teams (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        scope       TEXT NOT NULL DEFAULT 'full',
        created_by  TEXT NOT NULL,
        created_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS team_members (
        team_id   TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        user_id   TEXT NOT NULL,
        role      TEXT NOT NULL DEFAULT 'member',
        joined_at TEXT NOT NULL,
        PRIMARY KEY (team_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS team_invites (
        id         TEXT PRIMARY KEY,
        team_id    TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        email      TEXT NOT NULL,
        invited_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        status     TEXT NOT NULL DEFAULT 'pending'
    );

    CREATE INDEX IF NOT EXISTS idx_groups_project     ON groups(project_id);
    CREATE INDEX IF NOT EXISTS idx_todos_group        ON todos(group_id);
    CREATE INDEX IF NOT EXISTS idx_projects_owner     ON projects(owner);
    CREATE INDEX IF NOT EXISTS idx_projects_deleted   ON projects(deleted_at);
    CREATE INDEX IF NOT EXISTS idx_projects_team      ON projects(team_id);
    CREATE INDEX IF NOT EXISTS idx_users_name         ON users(name);
    CREATE INDEX IF NOT EXISTS idx_users_email        ON users(email);
    CREATE INDEX IF NOT EXISTS idx_views_project      ON project_views(project_id);
    CREATE INDEX IF NOT EXISTS idx_team_members_user  ON team_members(user_id);
    CREATE INDEX IF NOT EXISTS idx_team_invites_email ON team_invites(email);
    CREATE INDEX IF NOT EXISTS idx_team_invites_team  ON team_invites(team_id);
`;

export const MIGRATIONS = [
  {
    id: '001_baseline',
    description: 'Create the baseline Postgres schema',
    async up(d) {
      await d.exec(SCHEMA_DDL);
    },
  },
  {
    id: '002_query_indexes',
    description: 'Match indexes to the Postgres query patterns',
    async up(d) {
      await d.run(`
                UPDATE team_invites a SET status = 'cancelled'
                FROM team_invites b
                WHERE a.status = 'pending' AND b.status = 'pending'
                  AND a.team_id = b.team_id AND a.email = b.email
                  AND (a.created_at, a.id) > (b.created_at, b.id)
            `);
      await d.exec(`
                DROP INDEX IF EXISTS idx_groups_project;
                DROP INDEX IF EXISTS idx_todos_group;
                DROP INDEX IF EXISTS idx_projects_owner;
                DROP INDEX IF EXISTS idx_projects_deleted;
                DROP INDEX IF EXISTS idx_projects_team;
                DROP INDEX IF EXISTS idx_users_name;

                CREATE INDEX IF NOT EXISTS idx_groups_project_order  ON groups(project_id, sort_order);
                CREATE INDEX IF NOT EXISTS idx_todos_group_order     ON todos(group_id, sort_order);
                CREATE INDEX IF NOT EXISTS idx_projects_team_live    ON projects(team_id, created_at) WHERE deleted_at IS NULL;
                CREATE INDEX IF NOT EXISTS idx_projects_team_trash   ON projects(team_id, deleted_at) WHERE deleted_at IS NOT NULL;
                CREATE UNIQUE INDEX IF NOT EXISTS idx_team_invites_pending ON team_invites(team_id, email) WHERE status = 'pending';
            `);
    },
  },
  {
    id: '003_timestamptz',
    description: 'Store timestamps as timestamptz instead of ISO text and epoch milliseconds',
    async up(d) {
      await d.exec(`SET LOCAL TimeZone = 'UTC'`);
      const ts = col => `ALTER COLUMN ${col} TYPE timestamptz USING NULLIF(${col}, '')::timestamptz`;
      const ms = col => `ALTER COLUMN ${col} TYPE timestamptz USING to_timestamp(${col} / 1000.0)`;
      await d.exec(`
                ALTER TABLE projects ${['created_at', 'updated_at', 'restored_at', 'deleted_at'].map(ts).join(', ')};
                ALTER TABLE groups ${ts('created_at')};
                ALTER TABLE todos ${['created_at', 'status_changed_at', 'updated_at'].map(ts).join(', ')};
                ALTER TABLE users ${ts('created_at')};
                ALTER TABLE teams ${ts('created_at')};
                ALTER TABLE team_members ${ts('joined_at')};
                ALTER TABLE team_invites ${ts('created_at')};
                ALTER TABLE project_views ${ts('created_at')}, ${ms('expires_at')};
                ALTER TABLE sessions ${ms('expires_at')};
            `);
    },
  },
  {
    id: '004_one_personal_team',
    description: 'Allow one personal team per user',
    async up(d) {
      await d.exec(`
                CREATE TEMP TABLE personal_dupes ON COMMIT DROP AS
                SELECT id, keep FROM (
                    SELECT id, first_value(id) OVER (PARTITION BY created_by ORDER BY created_at, id) AS keep
                    FROM teams WHERE scope = 'user'
                ) ranked
                WHERE id <> keep;

                UPDATE projects p SET team_id = x.keep FROM personal_dupes x WHERE p.team_id = x.id;
                INSERT INTO team_members (team_id, user_id, role, joined_at)
                    SELECT x.keep, m.user_id, m.role, m.joined_at
                    FROM team_members m JOIN personal_dupes x ON x.id = m.team_id
                    ON CONFLICT (team_id, user_id) DO NOTHING;
                DELETE FROM teams WHERE id IN (SELECT id FROM personal_dupes);

                CREATE UNIQUE INDEX idx_teams_personal ON teams(created_by) WHERE scope = 'user';
            `);
    },
  },
  {
    id: '005_projects_team_fk',
    description: 'Require projects to reference an existing team',
    async up(d) {
      const dangling = 'p.team_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM teams x WHERE x.id = p.team_id)';
      const { n } = await d.get(`SELECT COUNT(*)::int AS n FROM projects p WHERE ${dangling}`);
      if (n > 0) {
        console.log(`[MIGRATE] reassigning ${n} project(s) with a missing team`);
        await d.exec(`
                    CREATE TEMP TABLE new_personal ON COMMIT DROP AS
                    SELECT gen_random_uuid()::text AS id, owner
                    FROM (SELECT DISTINCT owner FROM projects p WHERE ${dangling}) o
                    WHERE NOT EXISTS (SELECT 1 FROM teams t WHERE t.scope = 'user' AND t.created_by = o.owner);

                    INSERT INTO teams (id, name, scope, created_by, created_at)
                        SELECT id, 'Personal', 'user', owner, now() FROM new_personal;
                    INSERT INTO team_members (team_id, user_id, role, joined_at)
                        SELECT id, owner, 'lead', now() FROM new_personal;

                    UPDATE projects p SET team_id = t.id
                    FROM teams t
                    WHERE t.scope = 'user' AND t.created_by = p.owner AND ${dangling};
                `);
      }
      await d.exec('ALTER TABLE projects ADD CONSTRAINT projects_team_fk FOREIGN KEY (team_id) REFERENCES teams(id)');
    },
  },
  {
    id: '006_projects_team_index',
    description: 'Index projects.team_id for foreign key checks and team deletes',
    async up(d) {
      await d.exec('CREATE INDEX IF NOT EXISTS idx_projects_team ON projects(team_id)');
    },
  },
  {
    id: '007_unescape_notes',
    description: 'Store notes as typed instead of with < and > escaped',
    async up(d) {
      await d.run(`
                UPDATE todos SET notes = replace(replace(notes, '&lt;', '<'), '&gt;', '>')
                WHERE notes LIKE '%&lt;%' OR notes LIKE '%&gt;%'
            `);
    },
  },
];

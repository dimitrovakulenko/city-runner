"""Local public municipal boundaries and measured provider transfer."""

from alembic import op

revision = "0021_local_city_index"
down_revision = "0020_analytics_handoff"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""CREATE TABLE city_boundary_index (
        country_code CHAR(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
        relation_id BIGINT NOT NULL CHECK (relation_id>0),
        admin_level SMALLINT NOT NULL CHECK (admin_level BETWEEN 2 AND 10),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
        boundary geometry(MultiPolygon,4326) NOT NULL,
        source_version VARCHAR(100) NOT NULL,
        PRIMARY KEY (country_code,relation_id)
    )""")
    op.execute("CREATE INDEX ix_city_boundary_index_geometry ON city_boundary_index USING GIST(boundary)")
    op.execute("""CREATE TABLE city_boundary_index_state (
        singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
        revision BIGINT NOT NULL DEFAULT 0 CHECK (revision>=0)
    )""")
    op.execute("INSERT INTO city_boundary_index_state(singleton) VALUES(TRUE)")
    op.execute("""ALTER TABLE activity_preparation_requests
        ADD COLUMN boundary_index_revision BIGINT NOT NULL DEFAULT 0,
        ADD COLUMN boundary_index_policy VARCHAR(64)""")
    # Historical maximum-size reservations are unmeasured; start a new accounting
    # period only when no old worker is in flight. Keep the daily request count.
    op.execute("""UPDATE city_provider_admission SET bytes_reserved=0
        WHERE singleton=TRUE AND active_task_key IS NULL""")


def downgrade():
    op.execute("""ALTER TABLE activity_preparation_requests
        DROP COLUMN boundary_index_policy,DROP COLUMN boundary_index_revision""")
    op.execute("DROP TABLE city_boundary_index_state")
    op.execute("DROP TABLE city_boundary_index")

# Backup and restore helpers for PostgreSQL and local Storage.

stop_writers() {
    services=$(docker compose config --services | awk '$0 != "db" { print }')
    if [ -n "$services" ]; then
        # shellcheck disable=SC2086
        docker compose stop $services
    fi
}

create_backup() {
    require_env
    require_docker
    require_command openssl "openssl is required"
    mkdir -p backups
    db_name=$(env_value POSTGRES_DB)
    backup_id="nuvio-$(date -u +%Y%m%dT%H%M%SZ)-$(openssl rand -hex 3)"
    target="$ROOT/backups/$backup_id"
    mkdir -m 700 "$target"

    if ! {
        docker compose exec -T db pg_dump \
            -U supabase_admin \
            -d "$db_name" \
            --format=custom \
            --data-only \
            --no-owner \
            --no-privileges \
            --schema=public \
            --schema=auth \
            --schema=storage \
            --schema=nuvio_private \
            --schema=nuvio_migrations \
            > "$target/database.dump" &&
        host_uid=$(id -u) &&
        host_gid=$(id -g) &&
        docker compose run --rm --no-deps \
            --entrypoint sh \
            -e HOST_UID="$host_uid" \
            -e HOST_GID="$host_gid" \
            -v "$target:/backup:z" \
            storage \
            -c 'tar -czf /backup/storage.tar.gz -C /var/lib/storage . && chown "$HOST_UID:$HOST_GID" /backup/storage.tar.gz' &&
        git_commit=$(git rev-parse HEAD 2>/dev/null || printf 'unknown') &&
        migration_count=$(docker compose exec -T db psql -U supabase_admin -d "$db_name" -Atc "select count(*) from nuvio_migrations.schema_migrations") &&
        {
            printf 'FORMAT_VERSION=1\n'
            printf 'CREATED_AT=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
            printf 'GIT_COMMIT=%s\n' "$git_commit"
            printf 'MIGRATION_COUNT=%s\n' "$migration_count"
        } > "$target/manifest.env" &&
        (
            cd "$target"
            sha256sum database.dump storage.tar.gz manifest.env > SHA256SUMS
        ) &&
        chmod 600 "$target"/*
    }; then
        rm -rf "$target"
        die "backup creation failed; removed incomplete backup directory"
    fi

    LAST_BACKUP_PATH="$target"
}

backup() {
    require_env
    require_docker
    require_command sha256sum "sha256sum is required"
    ensure_external_proxy_network
    stop_writers
    trap 'docker compose up -d >/dev/null 2>&1 || true' 0 1 2 15
    create_backup
    docker compose up -d --wait
    trap - 0 1 2 15
    startup_doctor
    echo "Backup written to $LAST_BACKUP_PATH"
}

restore() {
    require_env
    require_docker
    ensure_external_proxy_network
    require_command sha256sum "sha256sum is required"

    [ $# -ge 1 ] || die "restore needs a backup directory"
    backup_dir=$1
    shift
    [ "${1:-}" = "--yes" ] || die "restore is destructive; rerun with: ./nuvio restore $backup_dir --yes"

    case "$backup_dir" in
        /*) ;;
        *) backup_dir="$ROOT/$backup_dir" ;;
    esac

    [ -d "$backup_dir" ] || die "backup directory not found: $backup_dir"
    for file in database.dump storage.tar.gz manifest.env SHA256SUMS; do
        [ -f "$backup_dir/$file" ] || die "backup is missing $file"
    done

    format_version=$(grep '^FORMAT_VERSION=' "$backup_dir/manifest.env" | cut -d= -f2-)
    [ "$format_version" = "1" ] || die "unsupported backup format: ${format_version:-unknown}"
    (
        cd "$backup_dir"
        sha256sum -c SHA256SUMS
    )

    backup_migration_count=$(grep '^MIGRATION_COUNT=' "$backup_dir/manifest.env" | cut -d= -f2-)
    case "$backup_migration_count" in
        ""|*[!0-9]*) die "backup manifest has an invalid migration count" ;;
    esac
    db_name=$(env_value POSTGRES_DB)
    current_migration_count=$(docker compose exec -T db psql -U supabase_admin -d "$db_name" -Atc "select count(*) from nuvio_migrations.schema_migrations")
    if [ "$backup_migration_count" -gt "$current_migration_count" ]; then
        die "backup uses a newer database schema; update this checkout before restoring"
    fi

    stop_writers
    trap 'docker compose up -d >/dev/null 2>&1 || true' 0 1 2 15
    echo "Creating a safety backup before restore..."
    create_backup
    trap - 0 1 2 15
    echo "Safety backup written to $LAST_BACKUP_PATH"

    trap 'echo "Restore failed. Recover using safety backup: ./nuvio restore $LAST_BACKUP_PATH --yes" >&2' 0 1 2 15

    docker compose exec -T db psql -v ON_ERROR_STOP=1 -U supabase_admin -d "$db_name" <<'SQL'
DO $$
DECLARE
    table_list text;
BEGIN
    SELECT string_agg(format('%I.%I', schemaname, tablename), ', ')
    INTO table_list
    FROM pg_tables
    WHERE schemaname IN ('public', 'auth', 'storage', 'nuvio_private', 'nuvio_migrations');

    IF table_list IS NOT NULL THEN
        EXECUTE 'TRUNCATE TABLE ' || table_list || ' RESTART IDENTITY CASCADE';
    END IF;
END
$$;
SQL

    docker compose exec -T db pg_restore \
        -U supabase_admin \
        -d "$db_name" \
        --data-only \
        --disable-triggers \
        --no-owner \
        --no-privileges \
        --exit-on-error \
        < "$backup_dir/database.dump"

    docker compose run --rm --no-deps \
        --entrypoint sh \
        -v "$backup_dir:/backup:ro,z" \
        storage \
        -c 'find /var/lib/storage -mindepth 1 -delete && tar -xzf /backup/storage.tar.gz -C /var/lib/storage'

    docker compose up -d --wait
    migrate
    configure_instance
    seed_avatar_assets
    startup_doctor
    trap - 0 1 2 15
    echo "Restore complete. Safety backup: $LAST_BACKUP_PATH"
}

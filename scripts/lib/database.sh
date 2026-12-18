# Database migration, instance configuration, and Storage asset seeding helpers.

migrate() {
    require_env
    require_docker
    db_name=$(env_value POSTGRES_DB)

    applied_versions=""
    table_exists=$(docker compose exec -T db psql -U supabase_admin -d "$db_name" -Atc \
        "select to_regclass('nuvio_migrations.schema_migrations') is not null" 2>/dev/null || true)
    if [ "$table_exists" = "t" ]; then
        applied_versions=$(docker compose exec -T db psql -U supabase_admin -d "$db_name" -Atc \
            "select version from nuvio_migrations.schema_migrations" 2>/dev/null || true)
    fi

    for migration in database/migrations/*.sql; do
        [ -f "$migration" ] || continue
        name=$(basename "$migration")
        version=${name%%_*}
        case "$version" in
            ""|*[!0-9]*) die "invalid migration version prefix in $name" ;;
        esac

        if [ -n "$applied_versions" ] && printf '%s\n' "$applied_versions" | grep -Fxq "$version"; then
            continue
        fi

        echo "Applying $name"
        docker compose exec -T db psql -v ON_ERROR_STOP=1 -U supabase_admin -d "$db_name" < "$migration"
        applied_versions="${applied_versions}
${version}"
    done
}

configure_instance() {
    require_env
    require_docker
    db_name=$(env_value POSTGRES_DB)
    catalog_url=$(env_value DEFAULT_CATALOG_URL)
    if [ -z "$catalog_url" ]; then
        catalog_url="https://catalog.nuvio.tv/manifest.json"
        set_env DEFAULT_CATALOG_URL "$catalog_url"
    fi

    validate_http_url "$catalog_url" "DEFAULT_CATALOG_URL"

    docker compose exec -T db psql \
        -v ON_ERROR_STOP=1 \
        -v "catalog_url=$catalog_url" \
        -U supabase_admin \
        -d "$db_name" <<'SQL'
INSERT INTO nuvio_private.instance_settings (key, value, updated_at)
VALUES ('default_catalog_url', :'catalog_url', now())
ON CONFLICT (key) DO UPDATE
SET value = excluded.value,
    updated_at = excluded.updated_at;
SQL
}

seed_avatar_assets() {
    require_env
    require_command curl "curl is required to seed avatar assets"

    avatar_dir="$ROOT/assets/avatars"
    [ -d "$avatar_dir" ] || die "avatar seed directory is missing: $avatar_dir"

    kong_port=$(env_value KONG_HTTP_PORT)
    service_role_key=$(env_value SERVICE_ROLE_KEY)
    validate_port "$kong_port" "KONG_HTTP_PORT"
    validate_header_token "$service_role_key" "SERVICE_ROLE_KEY"

    storage_url="http://127.0.0.1:$kong_port/storage/v1/object"
    asset_count=0
    uploaded_count=0

    seed_tmp=$(mktemp -d "${TMPDIR:-/tmp}/nuvio-seed-avatars.XXXXXX")
    chmod 700 "$seed_tmp"
    seed_curl_conf="$seed_tmp/curl.conf"
    avatar_response="$seed_tmp/response"
    trap 'rm -rf "$seed_tmp"' 0 1 2 15

    {
        printf 'silent\n'
        printf 'show-error\n'
        printf 'connect-timeout = 15\n'
        printf 'max-time = 60\n'
        printf 'header = "apikey: %s"\n' "$service_role_key"
        printf 'header = "Authorization: Bearer %s"\n' "$service_role_key"
        printf 'header = "Content-Type: image/png"\n'
        printf 'header = "Cache-Control: public, max-age=31536000, immutable"\n'
        printf 'header = "x-upsert: true"\n'
    } > "$seed_curl_conf"
    chmod 600 "$seed_curl_conf"

    for asset in "$avatar_dir"/*.png; do
        [ -f "$asset" ] || continue
        object_name=$(basename "$asset")
        asset_count=$((asset_count + 1))
        object_url="$storage_url/public/avatars/$object_name"

        if curl -fsSI --connect-timeout 10 --max-time 30 -o /dev/null "$object_url" 2>/dev/null; then
            continue
        fi

        if ! curl --config "$seed_curl_conf" --fail-with-body -o "$avatar_response" \
            -X POST \
            --data-binary "@$asset" \
            "$storage_url/avatars/$object_name"; then
            echo "ERROR: failed to upload avatar asset: $object_name" >&2
            if [ -s "$avatar_response" ]; then
                echo "Storage API response:" >&2
                cat "$avatar_response" >&2
                echo >&2
            fi
            rm -rf "$seed_tmp"
            trap - 0 1 2 15
            return 1
        fi
        uploaded_count=$((uploaded_count + 1))
    done

    rm -rf "$seed_tmp"
    trap - 0 1 2 15

    [ "$asset_count" -gt 0 ] || die "avatar seed directory contains no PNG assets"
    echo "OK  Avatar catalog assets ($asset_count present, $uploaded_count uploaded)"
}

# Shared configuration, validation, and environment helpers for Nuvio CLI scripts.
# Sourced by ./nuvio and scripts/*.sh (POSIX sh).

die() {
    echo "Error: $*" >&2
    exit 1
}

require_command() {
    command -v "$1" >/dev/null 2>&1 || die "${2:-$1 is required}"
}

require_docker() {
    require_command docker "Docker is required"
    docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required"
}

env_value() {
    key=$1
    [ -f .env ] || return 0
    while IFS= read -r line || [ -n "$line" ]; do
        line=${line%"$(printf '\r')"}
        case "$line" in
            "$key="*)
                printf '%s\n' "${line#*=}"
                return 0
                ;;
        esac
    done < .env
}

effective_publishable_key() {
    configured_publishable_key=$(env_value SUPABASE_PUBLISHABLE_KEY)
    configured_secret_key=$(env_value SUPABASE_SECRET_KEY)
    if [ -n "$configured_publishable_key" ] && [ -n "$configured_secret_key" ]; then
        printf '%s\n' "$configured_publishable_key"
    else
        env_value ANON_KEY
    fi
}

set_env() {
    key=$1
    value=$2
    temp_env=$(mktemp ./.env.tmp.XXXXXX)
    found=0

    if ! {
        while IFS= read -r line || [ -n "$line" ]; do
            line=${line%"$(printf '\r')"}
            case "$line" in
                "$key="*)
                    printf '%s=%s\n' "$key" "$value"
                    found=1
                    ;;
                *) printf '%s\n' "$line" ;;
            esac
        done < .env

        if [ "$found" -eq 0 ]; then
            printf '%s=%s\n' "$key" "$value"
        fi
    } > "$temp_env"; then
        rm -f "$temp_env"
        die "failed to update .env for $key"
    fi

    chmod 600 "$temp_env"
    mv "$temp_env" .env
}

require_env() {
    [ -f .env ] || die "not configured; run ./nuvio setup first"

    # Add the local port overlay for configurations created before it existed.
    if [ "${COMPOSE_FILE+x}" != "x" ]; then
        configured_compose_files=$(env_value COMPOSE_FILE)
        case "$configured_compose_files" in
            ""|compose.yml) export COMPOSE_FILE=compose.yml:compose.local.yml ;;
        esac
    fi

    # Preserve the service set used before COMPOSE_PROFILES was introduced.
    if ! grep -q '^COMPOSE_PROFILES=' .env && [ "${COMPOSE_PROFILES+x}" != "x" ]; then
        export COMPOSE_PROFILES=studio,realtime
    fi
}

active_profiles() {
    if [ "${COMPOSE_PROFILES+x}" = "x" ]; then
        printf '%s\n' "$COMPOSE_PROFILES"
    else
        env_value COMPOSE_PROFILES
    fi
}

profile_enabled() {
    case ",$(active_profiles)," in
        *,"$1",*) return 0 ;;
        *) return 1 ;;
    esac
}

active_compose_files() {
    if [ "${COMPOSE_FILE+x}" = "x" ]; then
        printf '%s\n' "$COMPOSE_FILE"
    else
        env_value COMPOSE_FILE
    fi
}

deployment_proxy_mode() {
    configured_proxy_mode=$(env_value NUVIO_PROXY_MODE)
    case "$configured_proxy_mode" in
        local|bundled|external)
            printf '%s\n' "$configured_proxy_mode"
            return
            ;;
    esac

    case "$(active_compose_files)" in
        *compose.external-proxy.yml*) printf 'external\n' ;;
        *compose.production.yml*) printf 'bundled\n' ;;
        *) printf 'local\n' ;;
    esac
}

validate_http_url() {
    value=$1
    label=$2
    case "$value" in
        ""|*[[:space:]]*) die "$label must be an http:// or https:// URL without spaces" ;;
        http://?*|https://?*) ;;
        *) die "$label must be an http:// or https:// URL" ;;
    esac
}

normalize_domain() {
    domain_to_normalize=$1
    domain_to_normalize=${domain_to_normalize#http://}
    domain_to_normalize=${domain_to_normalize#https://}
    domain_to_normalize=${domain_to_normalize%/}
    case "$domain_to_normalize" in
        ""|*/*|*:*|*[!A-Za-z0-9.-]*|.*|*.|-*|*-)
            die "domain must be a valid hostname without scheme, path, or port"
            ;;
    esac
    printf '%s\n' "$domain_to_normalize"
}

validate_proxy_mode() {
    case "$1" in
        bundled|external) ;;
        *) die "proxy mode must be bundled or external" ;;
    esac
}

validate_port() {
    port_to_validate=$1
    label=$2
    case "$port_to_validate" in
        ""|*[!0-9]*) die "$label must be a port number" ;;
    esac
    if [ "$port_to_validate" -lt 1 ] || [ "$port_to_validate" -gt 65535 ]; then
        die "$label must be between 1 and 65535"
    fi
}

validate_header_token() {
    value=$1
    label=$2
    case "$value" in
        ""|*[!A-Za-z0-9._-]*) die "$label has an invalid value" ;;
    esac
}

# Network, domain, reverse-proxy, and port diagnostic helpers for Nuvio CLI.

listening_port_owner() {
    inspected_port=$1

    if command -v ss >/dev/null 2>&1; then
        if socket_lines=$(ss -H -ltnp 2>/dev/null); then
            socket_line=$(printf '%s\n' "$socket_lines" | awk -v port="$inspected_port" '$4 ~ (":" port "$") { print; exit }')
            [ -n "$socket_line" ] || return 1
            socket_owner=$(printf '%s\n' "$socket_line" | sed -n 's/.*users:(("\([^"]*\)",pid=\([0-9][0-9]*\).*/\1 (PID \2)/p')
            [ -n "$socket_owner" ] || socket_owner="another process"
            printf '%s\n' "$socket_owner"
            return 0
        fi
    fi

    if command -v lsof >/dev/null 2>&1; then
        lsof_fields=$(lsof -nP -iTCP:"$inspected_port" -sTCP:LISTEN -Fpc 2>/dev/null || true)
        if [ -n "$lsof_fields" ]; then
            port_pid=$(printf '%s\n' "$lsof_fields" | sed -n 's/^p//p' | awk 'NR == 1 { print; exit }')
            process_name=$(printf '%s\n' "$lsof_fields" | sed -n 's/^c//p' | awk 'NR == 1 { print; exit }')
            if [ -n "$process_name" ] && [ -n "$port_pid" ]; then
                printf '%s (PID %s)\n' "$process_name" "$port_pid"
            else
                printf 'another process\n'
            fi
            return 0
        fi
    fi

    if command -v fuser >/dev/null 2>&1; then
        port_pids=$(fuser -n tcp "$inspected_port" 2>/dev/null || true)
        if [ -n "$port_pids" ]; then
            # shellcheck disable=SC2086
            set -- $port_pids
            port_pid=$1
            process_name=$(ps -p "$port_pid" -o comm= 2>/dev/null | awk 'NR == 1 { print; exit }')
            if [ -n "$process_name" ]; then
                printf '%s (PID %s)\n' "$process_name" "$port_pid"
            else
                printf 'another process (PID %s)\n' "$port_pid"
            fi
            return 0
        fi
    fi

    return 1
}

check_proxy_ports() {
    checked_proxy_mode=$1
    checked_proxy_port=$2
    external_proxy_command=$3
    conflicts=0

    if [ "$checked_proxy_mode" = "bundled" ]; then
        checked_ports="80 443"
    else
        checked_ports=$checked_proxy_port
    fi

    for checked_port in $checked_ports; do
        if port_owner=$(listening_port_owner "$checked_port"); then
            echo "Port $checked_port is already in use by $port_owner." >&2
            conflicts=1
        fi
    done

    [ "$conflicts" -eq 0 ] && return 0

    echo "" >&2
    if [ "$checked_proxy_mode" = "bundled" ]; then
        echo "Bundled Caddy needs ports 80 and 443." >&2
        echo "Use the existing reverse proxy with:" >&2
        echo "  $external_proxy_command" >&2
        echo "Or stop the listed service and rerun setup." >&2
    else
        echo "Choose another loopback gateway port with --proxy-port PORT." >&2
    fi
    exit 1
}

configure_domain_settings() {
    configured_domain=$1
    configured_proxy_mode=$2
    configured_proxy_port=$3
    redirect_url="https://${configured_domain}"

    if [ "$configured_proxy_mode" = "external" ]; then
        configured_compose_files="compose.yml:compose.external-proxy.yml"
    else
        configured_compose_files="compose.yml:compose.production.yml"
    fi

    set_env COMPOSE_FILE "$configured_compose_files"
    set_env NUVIO_PROXY_MODE "$configured_proxy_mode"
    set_env NUVIO_PROXY_PORT "$configured_proxy_port"
    set_env NUVIO_DOMAIN "$configured_domain"
    set_env SUPABASE_PUBLIC_URL "https://${configured_domain}"
    set_env API_EXTERNAL_URL "https://${configured_domain}"
    set_env SITE_URL "https://${configured_domain}"
    set_env ADDITIONAL_REDIRECT_URLS "$redirect_url"
    set_env MAILER_EXTERNAL_HOSTS "$configured_domain"
    set_env WEBAUTHN_RP_ID "$configured_domain"
    set_env WEBAUTHN_RP_ORIGINS "$redirect_url"
}

validate_domain_configuration() {
    validation_domain=$1
    validation_proxy_mode=$2
    validation_proxy_port=$3
    validation_redirect_url="https://${validation_domain}"

    if [ "$validation_proxy_mode" = "external" ]; then
        validation_compose_files="compose.yml:compose.external-proxy.yml"
    else
        validation_compose_files="compose.yml:compose.production.yml"
    fi

    COMPOSE_FILE="$validation_compose_files" \
    NUVIO_PROXY_MODE="$validation_proxy_mode" \
    NUVIO_PROXY_PORT="$validation_proxy_port" \
    NUVIO_DOMAIN="$validation_domain" \
    SUPABASE_PUBLIC_URL="https://${validation_domain}" \
    API_EXTERNAL_URL="https://${validation_domain}" \
    SITE_URL="https://${validation_domain}" \
    ADDITIONAL_REDIRECT_URLS="$validation_redirect_url" \
    MAILER_EXTERNAL_HOSTS="$validation_domain" \
    WEBAUTHN_RP_ID="$validation_domain" \
    WEBAUTHN_RP_ORIGINS="$validation_redirect_url" \
        docker compose config --quiet
}

ensure_external_proxy_network() {
    [ "$(deployment_proxy_mode)" = "external" ] || return 0

    proxy_network=$(env_value NUVIO_PROXY_NETWORK)
    [ -n "$proxy_network" ] || proxy_network="nuvio-proxy"
    case "$proxy_network" in
        *[!A-Za-z0-9_.-]*) die "NUVIO_PROXY_NETWORK contains unsupported characters" ;;
    esac

    if ! docker network inspect "$proxy_network" >/dev/null 2>&1; then
        docker network create "$proxy_network" >/dev/null
        echo "Created external proxy network: $proxy_network"
    fi
}

account_dashboard_url() {
    case "$(deployment_proxy_mode)" in
        bundled|external)
            env_value SUPABASE_PUBLIC_URL
            return
            ;;
    esac

    dashboard_port=$(env_value ACCOUNT_DASHBOARD_PORT)
    [ -n "$dashboard_port" ] || dashboard_port=3000
    validate_port "$dashboard_port" "ACCOUNT_DASHBOARD_PORT"
    printf 'http://localhost:%s\n' "$dashboard_port"
}

print_external_proxy_instructions() {
    external_domain=$1
    external_port=$2

    echo ""
    echo "External proxy mode configured."
    echo ""
    echo "After ./nuvio up, Nuvio is available internally at http://127.0.0.1:${external_port}."
    echo "HTTPS is not configured automatically. Your existing reverse proxy manages the TLS certificate."
    echo ""
    echo "Next:"
    echo "1. Configure ${external_domain} in your existing reverse proxy."
    echo "2. Proxy it to http://127.0.0.1:${external_port}."
    echo "3. Obtain and install a TLS certificate for ${external_domain}."
    echo "4. Run ./nuvio doctor."
    echo ""
    echo "Guide: docs/external-proxy.md"
}

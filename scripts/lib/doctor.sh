# Health checks, discovery validation, and credential display helpers.

check_services() {
    checked_dashboard_url=$1
    checked_backend_url=$2
    anon_key=$(env_value ANON_KEY)
    expected_discovery_url=$(env_value SUPABASE_PUBLIC_URL)
    expected_discovery_key=$(effective_publishable_key)

    curl -fsS --connect-timeout 10 --max-time 30 -o /dev/null "$checked_dashboard_url/account/login"
    echo "OK  Account Dashboard"

    if ! discovery_response=$(curl -fsS --connect-timeout 10 --max-time 30 "${checked_backend_url%/}/.well-known/nuvio"); then
        die "Backend discovery endpoint is unavailable"
    fi
    printf '%s' "$discovery_response" | grep -Fq '"version":1' || die "Backend discovery version is invalid"
    printf '%s' "$discovery_response" | grep -Fq '"service":"nuvio"' || die "Backend discovery service is invalid"
    printf '%s' "$discovery_response" | grep -Fq "\"backend_url\":\"$expected_discovery_url\"" || die "Backend discovery URL does not match SUPABASE_PUBLIC_URL"
    printf '%s' "$discovery_response" | grep -Fq "\"publishable_key\":\"$expected_discovery_key\"" || die "Backend discovery publishable key is invalid"
    echo "OK  Backend Discovery"

    curl -fsS --connect-timeout 10 --max-time 30 -o /dev/null -H "apikey: $anon_key" "$checked_backend_url/auth/v1/health"
    echo "OK  Auth"
    curl -fsS --connect-timeout 10 --max-time 30 -o /dev/null -X POST -H "apikey: $anon_key" -H "Authorization: Bearer $anon_key" "$checked_backend_url/rest/v1/rpc/health_ping"
    echo "OK  Database and REST API"
    curl -fsS --connect-timeout 10 --max-time 30 -o /dev/null -H "apikey: $anon_key" "$checked_backend_url/storage/v1/status"
    echo "OK  Storage"
    curl -fsS --connect-timeout 10 --max-time 30 -o /dev/null -H "apikey: $anon_key" -H "Authorization: Bearer $anon_key" "$checked_backend_url/functions/v1/health-check"
    echo "OK  Edge Functions"
}

doctor() {
    require_env
    require_command curl "curl is required for health checks"
    check_services "$(account_dashboard_url)" "$(env_value SUPABASE_PUBLIC_URL)"
}

startup_doctor() {
    require_command curl "curl is required for health checks"
    if [ "$(deployment_proxy_mode)" = "external" ]; then
        proxy_port=$(env_value NUVIO_PROXY_PORT)
        [ -n "$proxy_port" ] || proxy_port=8080
        validate_port "$proxy_port" "NUVIO_PROXY_PORT"
        proxy_url="http://127.0.0.1:${proxy_port}"
        check_services "$proxy_url" "$proxy_url"
        echo "OK  External proxy upstream ($proxy_url)"
        echo "Run ./nuvio doctor to verify the public HTTPS route."
    else
        doctor
    fi
}

credentials() {
    require_env
    backend_url=$(env_value SUPABASE_PUBLIC_URL)
    echo "Account dashboard:  $(account_dashboard_url)"
    echo "Backend URL:       $backend_url"
    echo "Discovery endpoint: ${backend_url%/}/.well-known/nuvio"
    echo "Publishable key:   $(effective_publishable_key)"
    if profile_enabled studio; then
        echo "Studio URL:        http://localhost:$(env_value KONG_HTTP_PORT)"
        echo "Studio username:   $(env_value DASHBOARD_USERNAME)"
        echo "Studio password:   $(env_value DASHBOARD_PASSWORD)"
    else
        echo "Studio:            disabled"
    fi
}

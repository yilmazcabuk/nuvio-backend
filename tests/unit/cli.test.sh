#!/bin/sh

set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/nuvio-cli-test.XXXXXX")

cleanup() {
    rm -rf "$TMP_DIR"
}
trap cleanup 0 1 2 15

cd "$TMP_DIR"

# shellcheck source=scripts/lib/common.sh
. "$ROOT/scripts/lib/common.sh"
# shellcheck source=scripts/lib/network.sh
. "$ROOT/scripts/lib/network.sh"
# shellcheck source=scripts/lib/doctor.sh
. "$ROOT/scripts/lib/doctor.sh"

assert_eq() {
    label=$1
    expected=$2
    actual=$3
    if [ "$expected" != "$actual" ]; then
        echo "FAIL $label: expected '$expected', got '$actual'" >&2
        exit 1
    fi
    echo "OK   $label"
}

assert_fails() {
    label=$1
    shift
    if ("$@") >/dev/null 2>&1; then
        echo "FAIL $label: expected non-zero exit" >&2
        exit 1
    fi
    echo "OK   $label"
}

# 1. env_value and set_env behavior (including missing keys and CRLF)
printf 'FOO=bar\r\nANON_KEY=legacy-anon\n' > .env
assert_eq "env_value strips CR" "bar" "$(env_value FOO)"
assert_eq "env_value returns empty on missing key" "" "$(env_value DOES_NOT_EXIST)"

set_env FOO updated
assert_eq "set_env updates existing key" "updated" "$(env_value FOO)"
set_env NEW_KEY hello=world
assert_eq "set_env appends new key with equals" "hello=world" "$(env_value NEW_KEY)"

# 2. effective_publishable_key resolution (legacy vs opaque)
assert_eq "effective_publishable_key falls back to ANON_KEY" "legacy-anon" "$(effective_publishable_key)"
set_env SUPABASE_PUBLISHABLE_KEY sb_publishable_123
assert_eq "effective_publishable_key requires both publishable and secret" "legacy-anon" "$(effective_publishable_key)"
set_env SUPABASE_SECRET_KEY sb_secret_456
assert_eq "effective_publishable_key prefers opaque publishable key" "sb_publishable_123" "$(effective_publishable_key)"

# 3. credentials() outputs effective publishable key
set_env SUPABASE_PUBLIC_URL http://localhost:8000
set_env ACCOUNT_DASHBOARD_PORT 3000
set_env COMPOSE_PROFILES ""
creds_output=$(credentials)
printf '%s\n' "$creds_output" | grep -Fq "Publishable key:   sb_publishable_123" || {
    echo "FAIL credentials() did not output effective publishable key" >&2
    exit 1
}
echo "OK   credentials outputs effective publishable key"

# 4. Domain, URL, port, and header token validators
assert_eq "normalize_domain strips https and trailing slash" "api.example.com" "$(normalize_domain 'https://api.example.com/')"
assert_fails "normalize_domain rejects path" normalize_domain "api.example.com/path"
assert_fails "normalize_domain rejects port" normalize_domain "api.example.com:8443"
assert_fails "validate_http_url rejects bare scheme" validate_http_url "https://" "URL"
assert_fails "validate_http_url rejects spaces" validate_http_url "https://example.com/a b" "URL"
validate_http_url "https://catalog.nuvio.tv/manifest.json" "URL"
echo "OK   validate_http_url accepts valid https URL"
assert_fails "validate_port rejects 0" validate_port 0 "port"
assert_fails "validate_port rejects 65536" validate_port 65536 "port"
assert_fails "validate_port rejects non-numeric" validate_port abc "port"
validate_port 8080 "port"
echo "OK   validate_port accepts valid port"
assert_fails "validate_header_token rejects spaces" validate_header_token "bad token" "token"
validate_header_token "sb_publishable_abc.123-xyz" "token"
echo "OK   validate_header_token accepts valid token"

# 5. configure_domain_settings updates proxy mode and compose overlays
configure_domain_settings "backend.example.com" "external" "18080"
assert_eq "deployment_proxy_mode external" "external" "$(deployment_proxy_mode)"
assert_eq "COMPOSE_FILE external" "compose.yml:compose.external-proxy.yml" "$(env_value COMPOSE_FILE)"
assert_eq "account_dashboard_url external" "https://backend.example.com" "$(account_dashboard_url)"

configure_domain_settings "backend.example.com" "bundled" "8080"
assert_eq "deployment_proxy_mode bundled" "bundled" "$(deployment_proxy_mode)"
assert_eq "COMPOSE_FILE bundled" "compose.yml:compose.production.yml" "$(env_value COMPOSE_FILE)"

# 6. setup validates --catalog-url before creating .env
rm -f .env
assert_fails "nuvio setup rejects invalid --catalog-url before touching .env" \
    sh "$ROOT/nuvio" setup --catalog-url "not-a-url"
[ ! -f .env ] || { echo "FAIL setup left .env behind after validation failure" >&2; exit 1; }
echo "OK   nuvio setup leaves no .env on invalid --catalog-url"

echo "ALL CLI UNIT TESTS PASSED"

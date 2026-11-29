#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <string>

#include <nlohmann/json.hpp>

#ifndef JWT_DISABLE_PICOJSON
#define JWT_DISABLE_PICOJSON
#endif
#include <jwt-cpp/traits/nlohmann-json/traits.h>

#include <auth.h>

using namespace hkp;
using Traits = jwt::traits::nlohmann_json;
using Clock = std::chrono::system_clock;

namespace
{
// Deterministic test RSA keypair (2048-bit). The public key is pinned on the
// Authenticator; tokens are minted with the private key. This keeps the whole
// verification path network-free.
const std::string kPrivateKey = R"(-----BEGIN RSA PRIVATE KEY-----
MIIEowIBAAKCAQEAqnILDcP+SMkXmhVN+NA6iUzS74zdXO+bZFjA1p1fp69OYNie
ywUtplk/rzpZKl3vtnSt9az5hV+a/On0AMGnrpMoiR3lSD1EsDu6qQbv+4nquf/h
b1qm8msO+vrrREtNEjwNbudItSQMlz9Qb11m7ZnaJzZE3yWHv/NgLuKsh/1uVKVX
TYcI43F+EIhDjn119rsAGnK6e3TIBGAAZ5OtQTtQ3h47+UDSdMMSxI6NQf4o4pmh
7Dfv7Cw2rB2xhBdGwTCkLhDIHXVIHgdDIu+Rd2NcR/RhmS0Uyb/QrsBTGlMWJQEq
ie1EaLgkcHpiUSShSI53/jNf5jfTPEQarynMRwIDAQABAoIBAG1T610wC0o6moX+
Bl6DihiJi3+WVmMHWiAagc7ncPTJELg0Gl7U+nwKITxPa+QuDtV0sCS2h/KR6YMy
uY1GqjzjLYwN/gTBL+7u0QMcbRBmXYZi6AIaHp2+KAS6r+/FcTEyDdfGSK/P6LeX
KAvW2G+tUO339GNB2no4LMjGIq6yxw77NrBcG+sU2Vm8vY0Kt39eFFa63z+PWSSZ
64gJ5m8Vr+Z8ijrDM0pu+p0271eItmBBRA8qsZDD6J7TPHOqR6DJk1H/XbyHGEdg
jICjPRH9F727lXC+KjBZAAP8nWousOiB9dOdygY2HLImlxt47/kPKL5xNsjf5JMH
bF72tdECgYEA3N2vXy/XjuGmppbbdCaGzY5zIkPmMhF4weY44oiWB3dJRPoLm2+e
2KMP/BtEh48Th48ikI6Fxs0lYAQaJ9JYe64wNthVUPnOBrPsWR+Qs0Qcd+tYEaY+
hIEBU88ZUSnPunYkrOkNogc4ofn29tm3DRvU4VIvNTh/YfzzNl6bQ7kCgYEAxY8W
VTI4w9bnHUYa/hSJZWmB4vX4rtzicr/O36Uduede+3DsOeD4l4AX94wEk3fhhsAB
0U3SNphlHpwaV77rWFD1c9Xb6fI6nQWFDiSr7Mcv0CT6RZs6Wj1P76S6oG+PNV7V
xxS5O9bto7MqsFMHUi9TFDR1y9i3idB5ZjWVj/8CgYA2HtBJV9TPOzX13kN6K7Ke
jghiXhb7L9LSWJKZ1/RDchRvJYJQnUJkPVi+YwQg34tejVFf8LyRIVXGOFscZOuv
qtg/qDUHuZ6lf9MrZ5Oyib8cF3wmHwF0wJPNsJK4k7FGNIr6H8VqbbCP6Et+44x6
VtaMO/I7bVOxdCU4rmgHaQKBgQCopCRkRaK/SkuvaZDRI6bFsvL1UxMd8eA8JA/s
SX6+mwsxiIuePLT4XpgW8KdXWxZheLYUfWHcyOpI3uh9zrQHh9R/NSes5OGz+GpE
UHmSfdYK0AX0NTXyojQCVZQaMCEHZhUHBGG6+xWQj/j422d8eHlq3f1QLYc/VX7M
CSHK8QKBgGHyiLY08KH99zrrKkrBEWD31MmQhROTxjb2SoOTlAdtqzs4LgcW+9l3
51MgLT2yzUJQBK4akB6/40oz65NlxtrjZGpiPIAvNu+5cVbpakc5EGoSB0xgjCCv
OTPBQOC/PpuTpAo7A13Hiz7h2VUzZNtvvHPBmyJ0Zwimr64v06JD
-----END RSA PRIVATE KEY-----)";

const std::string kPublicKey = R"(-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqnILDcP+SMkXmhVN+NA6
iUzS74zdXO+bZFjA1p1fp69OYNieywUtplk/rzpZKl3vtnSt9az5hV+a/On0AMGn
rpMoiR3lSD1EsDu6qQbv+4nquf/hb1qm8msO+vrrREtNEjwNbudItSQMlz9Qb11m
7ZnaJzZE3yWHv/NgLuKsh/1uVKVXTYcI43F+EIhDjn119rsAGnK6e3TIBGAAZ5Ot
QTtQ3h47+UDSdMMSxI6NQf4o4pmh7Dfv7Cw2rB2xhBdGwTCkLhDIHXVIHgdDIu+R
d2NcR/RhmS0Uyb/QrsBTGlMWJQEqie1EaLgkcHpiUSShSI53/jNf5jfTPEQarynM
RwIDAQAB
-----END PUBLIC KEY-----)";

constexpr const char* kIssuer = "https://hookitapp.eu.auth0.com/";
constexpr const char* kAudience = "spa-client-id";
constexpr const char* kKid = "test-key-1";
constexpr const char* kEmail = "owner@example.com";

struct TokenOpts
{
  std::string issuer = kIssuer;
  std::string audience = kAudience;
  std::string kid = kKid;
  std::string email = kEmail;
  bool emailVerified = true;
  bool expired = false;
  bool withExpiry = true;
  std::string subject = "auth0|abc123";
  bool notYetValid = false;
};

std::string mintToken(const TokenOpts& opts)
{
  const auto now = Clock::now();
  auto token = jwt::create<Traits>()
      .set_issuer(opts.issuer)
      .set_audience(opts.audience)
      .set_key_id(opts.kid)
      .set_issued_at(now - std::chrono::minutes(1))
      .set_payload_claim("email", jwt::basic_claim<Traits>(nlohmann::json(opts.email)))
      .set_payload_claim("email_verified",
                         jwt::basic_claim<Traits>(nlohmann::json(opts.emailVerified)));
  if (opts.withExpiry)
  {
    token.set_expires_at(opts.expired ? now - std::chrono::hours(1) : now + std::chrono::hours(1));
  }
  if (!opts.subject.empty())
  {
    token.set_subject(opts.subject);
  }
  if (opts.notYetValid)
  {
    token.set_not_before(now + std::chrono::hours(1));
  }
  return token.sign(jwt::algorithm::rs256(kPublicKey, kPrivateKey, "", ""));
}

AuthConfig jwtConfig()
{
  AuthConfig config;
  config.mode = AuthMode::Jwt;
  config.issuers.push_back(TrustedIssuer{kIssuer, "", {kAudience}});
  config.allowedEmails.push_back(kEmail);
  return config;
}

Authenticator makeAuthenticator()
{
  Authenticator auth(jwtConfig());
  auth.pinSigningKey(kIssuer, kKid, kPublicKey);
  return auth;
}

std::string bearer(const std::string& token)
{
  return "Bearer " + token;
}
}  // namespace

TEST_CASE("isLoopbackHost recognises local addresses", "[auth]")
{
  CHECK(isLoopbackHost("127.0.0.1"));
  CHECK(isLoopbackHost("127.1.2.3"));
  CHECK(isLoopbackHost("localhost"));
  CHECK(isLoopbackHost("::1"));
  CHECK(isLoopbackHost("::ffff:127.0.0.1"));
  CHECK(isLoopbackHost("  LOCALHOST "));
  CHECK_FALSE(isLoopbackHost("0.0.0.0"));
  CHECK_FALSE(isLoopbackHost("192.168.1.5"));
}

TEST_CASE("None mode authorizes every request", "[auth]")
{
  Authenticator auth(AuthConfig{});  // default mode == None
  CHECK(auth.isNoAuth());
  CHECK_FALSE(auth.isMisconfigured());
  CHECK(auth.authorize("").status == AuthStatus::Ok);
  CHECK(auth.authorize("garbage").status == AuthStatus::Ok);
}

TEST_CASE("Jwt mode with empty config is misconfigured and denies", "[auth]")
{
  AuthConfig config;
  config.mode = AuthMode::Jwt;  // exposed, but no issuers / allowed users
  Authenticator auth(config);
  CHECK_FALSE(auth.isNoAuth());
  CHECK(auth.isMisconfigured());
  // A well-formed, correctly-signed token is still denied: no trusted issuer.
  Authenticator pinned(config);
  pinned.pinSigningKey(kIssuer, kKid, kPublicKey);
  CHECK(pinned.authorize(bearer(mintToken({}))).status == AuthStatus::Unauthenticated);
}

TEST_CASE("Missing or malformed Authorization is unauthenticated", "[auth]")
{
  auto auth = makeAuthenticator();
  CHECK(auth.authorize("").status == AuthStatus::Unauthenticated);
  CHECK(auth.authorize("Bearer ").status == AuthStatus::Unauthenticated);
  CHECK(auth.authorize("Basic abc").status == AuthStatus::Unauthenticated);
  CHECK(auth.authorize("Bearer not-a-jwt").status == AuthStatus::Unauthenticated);
}

TEST_CASE("A valid, allow-listed token is authorized", "[auth]")
{
  auto auth = makeAuthenticator();
  const auto result = auth.authorize(bearer(mintToken({})));
  REQUIRE(result.status == AuthStatus::Ok);
  REQUIRE(result.principal.has_value());
  CHECK(result.principal->email == kEmail);
  CHECK(result.principal->iss == kIssuer);
  CHECK(result.principal->sub == "auth0|abc123");
}

TEST_CASE("Email allow-list is enforced", "[auth]")
{
  auto auth = makeAuthenticator();
  TokenOpts opts;
  opts.email = "intruder@example.com";
  CHECK(auth.authorize(bearer(mintToken(opts))).status == AuthStatus::Forbidden);
}

TEST_CASE("Allow-list match is case-insensitive", "[auth]")
{
  auto auth = makeAuthenticator();
  TokenOpts opts;
  opts.email = "Owner@Example.COM";
  CHECK(auth.authorize(bearer(mintToken(opts))).status == AuthStatus::Ok);
}

TEST_CASE("Unverified email is forbidden", "[auth]")
{
  auto auth = makeAuthenticator();
  TokenOpts opts;
  opts.emailVerified = false;
  CHECK(auth.authorize(bearer(mintToken(opts))).status == AuthStatus::Forbidden);
}

TEST_CASE("Wrong audience is rejected", "[auth]")
{
  auto auth = makeAuthenticator();
  TokenOpts opts;
  opts.audience = "some-other-client";
  CHECK(auth.authorize(bearer(mintToken(opts))).status == AuthStatus::Unauthenticated);
}

TEST_CASE("Untrusted issuer is rejected", "[auth]")
{
  auto auth = makeAuthenticator();
  TokenOpts opts;
  opts.issuer = "https://evil.example.com/";
  CHECK(auth.authorize(bearer(mintToken(opts))).status == AuthStatus::Unauthenticated);
}

TEST_CASE("Expired token is rejected", "[auth]")
{
  auto auth = makeAuthenticator();
  TokenOpts opts;
  opts.expired = true;
  CHECK(auth.authorize(bearer(mintToken(opts))).status == AuthStatus::Unauthenticated);
}

TEST_CASE("A token without an expiry or a subject is rejected", "[auth]")
{
  auto auth = makeAuthenticator();
  TokenOpts noExpiry;
  noExpiry.withExpiry = false;
  CHECK(auth.authorize(bearer(mintToken(noExpiry))).status == AuthStatus::Unauthenticated);
  TokenOpts noSubject;
  noSubject.subject = "";
  CHECK(auth.authorize(bearer(mintToken(noSubject))).status == AuthStatus::Unauthenticated);
}

TEST_CASE("A token not yet valid is rejected", "[auth]")
{
  auto auth = makeAuthenticator();
  TokenOpts opts;
  opts.notYetValid = true;
  CHECK(auth.authorize(bearer(mintToken(opts))).status == AuthStatus::Unauthenticated);
}

TEST_CASE("A token signed another way is rejected", "[auth]")
{
  auto auth = makeAuthenticator();
  const auto now = Clock::now();
  const auto hmac = jwt::create<Traits>()
      .set_issuer(kIssuer)
      .set_audience(kAudience)
      .set_key_id(kKid)
      .set_expires_at(now + std::chrono::hours(1))
      .set_subject("auth0|abc123")
      .set_payload_claim("email", jwt::basic_claim<Traits>(nlohmann::json(kEmail)))
      .set_payload_claim("email_verified", jwt::basic_claim<Traits>(nlohmann::json(true)))
      .sign(jwt::algorithm::hs256(kPublicKey));
  CHECK(auth.authorize(bearer(hmac)).status == AuthStatus::Unauthenticated);
}

TEST_CASE("An issuer that names no audience accepts nothing", "[auth]")
{
  AuthConfig config = jwtConfig();
  config.issuers.front().audiences.clear();
  Authenticator auth(config);
  auth.pinSigningKey(kIssuer, kKid, kPublicKey);
  CHECK(auth.authorize(bearer(mintToken({}))).status == AuthStatus::Unauthenticated);
}

TEST_CASE("Tampered signature is rejected", "[auth]")
{
  auto auth = makeAuthenticator();
  auto token = mintToken({});
  // Flip a character at the start of the signature segment. (Flipping the very
  // last character is unreliable: the RS256 signature is 2048 bits, so the final
  // base64url character carries only 2 meaningful bits with 4 zero-padding bits,
  // and a lenient decoder ignores those — the decoded signature would be
  // unchanged.)
  const auto sigStart = token.find_last_of('.') + 1;
  REQUIRE(sigStart < token.size());
  token[sigStart] = (token[sigStart] == 'A') ? 'B' : 'A';
  CHECK(auth.authorize(bearer(token)).status == AuthStatus::Unauthenticated);
}

// ── Scoped upload capability tokens ──────────────────────────────────────────

using namespace std::chrono_literals;

TEST_CASE("Capability token authorizes exactly its minted scope", "[auth][capability]")
{
  CapabilityStore store;
  const auto token = store.mintProcessRuntimeGrant("upload-server", 60s);
  REQUIRE_FALSE(token.empty());
  // 256-bit token, hex-encoded.
  CHECK(token.size() == 64);
  CHECK(store.authorize(token, "POST", "/runtimes/upload-server"));
}

TEST_CASE("Capability token is reusable within its TTL", "[auth][capability]")
{
  // Chunked uploads issue many POSTs against one token — it must not be single use.
  CapabilityStore store;
  const auto token = store.mintProcessRuntimeGrant("upload-server", 60s);
  for (int i = 0; i < 5; ++i)
  {
    CHECK(store.authorize(token, "POST", "/runtimes/upload-server"));
  }
}

TEST_CASE("Capability token is denied off-scope", "[auth][capability]")
{
  CapabilityStore store;
  const auto token = store.mintProcessRuntimeGrant("upload-server", 60s);

  SECTION("wrong method")
  {
    CHECK_FALSE(store.authorize(token, "GET", "/runtimes/upload-server"));
    CHECK_FALSE(store.authorize(token, "DELETE", "/runtimes/upload-server"));
  }
  SECTION("wrong path — a different runtime")
  {
    CHECK_FALSE(store.authorize(token, "POST", "/runtimes/other-runtime"));
  }
  SECTION("wrong path — the mint endpoint (cannot escalate to minting)")
  {
    CHECK_FALSE(store.authorize(token, "POST", "/auth/upload-token"));
  }
  SECTION("wrong path — a sub-resource of the scoped runtime")
  {
    CHECK_FALSE(store.authorize(token, "POST", "/runtimes/upload-server/services"));
  }
}

TEST_CASE("Unknown or empty capability token is denied", "[auth][capability]")
{
  CapabilityStore store;
  store.mintProcessRuntimeGrant("upload-server", 60s);
  CHECK_FALSE(store.authorize("", "POST", "/runtimes/upload-server"));
  CHECK_FALSE(store.authorize("deadbeef", "POST", "/runtimes/upload-server"));
}

TEST_CASE("Expired capability token is denied", "[auth][capability]")
{
  CapabilityStore store;
  const auto token = store.mintProcessRuntimeGrant("upload-server", 0s);
  // A zero-second TTL is already in the past by the time we check.
  CHECK_FALSE(store.authorize(token, "POST", "/runtimes/upload-server"));
}

TEST_CASE("Cleared capability tokens are revoked", "[auth][capability]")
{
  CapabilityStore store;
  const auto token = store.mintProcessRuntimeGrant("upload-server", 60s);
  REQUIRE(store.authorize(token, "POST", "/runtimes/upload-server"));
  store.clear();
  CHECK_FALSE(store.authorize(token, "POST", "/runtimes/upload-server"));
}

TEST_CASE("Minting requires a runtime id", "[auth][capability]")
{
  CapabilityStore store;
  CHECK(store.mintProcessRuntimeGrant("", 60s).empty());
}

TEST_CASE("Generic mintGrant scopes to an arbitrary method and path", "[auth][capability]")
{
  // The process-runtime wrapper is one caller of the generic core; the core can
  // scope a token to any single method+path.
  CapabilityStore store;
  const auto token = store.mintGrant("DELETE", "/runtimes/foo/services/bar", 60s);
  REQUIRE_FALSE(token.empty());
  CHECK(store.authorize(token, "DELETE", "/runtimes/foo/services/bar"));
  CHECK_FALSE(store.authorize(token, "POST", "/runtimes/foo/services/bar"));
  CHECK_FALSE(store.authorize(token, "DELETE", "/runtimes/foo"));
}

TEST_CASE("Generic mintGrant requires a method and a path", "[auth][capability]")
{
  CapabilityStore store;
  CHECK(store.mintGrant("", "/runtimes/foo", 60s).empty());
  CHECK(store.mintGrant("POST", "", 60s).empty());
}

TEST_CASE("Distinct grants scope independently", "[auth][capability]")
{
  CapabilityStore store;
  const auto a = store.mintProcessRuntimeGrant("runtime-a", 60s);
  const auto b = store.mintProcessRuntimeGrant("runtime-b", 60s);
  CHECK(a != b);
  CHECK(store.authorize(a, "POST", "/runtimes/runtime-a"));
  CHECK(store.authorize(b, "POST", "/runtimes/runtime-b"));
  // A grant for one runtime never authorizes the other.
  CHECK_FALSE(store.authorize(a, "POST", "/runtimes/runtime-b"));
  CHECK_FALSE(store.authorize(b, "POST", "/runtimes/runtime-a"));
}

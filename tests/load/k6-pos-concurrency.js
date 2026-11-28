import http from "k6/http";
import { check, sleep } from "k6";

/**
 * ═══════════════════════════════════════════════════════════════
 * 🦅 GymFlow SaaS — k6 Production Readiness & Concurrency Suite
 * ═══════════════════════════════════════════════════════════════
 * Run with:
 *   k6 run tests/load/k6-pos-concurrency.js
 * Optional env:
 *   BASE_URL=http://localhost:3000 TENANT_HOST=demo.localhost
 */

export const options = {
  scenarios: {
    health_probe_steady: {
      executor: "constant-arrival-rate",
      rate: 50,
      timeUnit: "1s",
      duration: "30s",
      preAllocatedVUs: 20,
      maxVUs: 100,
      exec: "healthProbe",
    },
    tenant_resolution_burst: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "10s", target: 50 },
        { duration: "20s", target: 100 },
        { duration: "10s", target: 0 },
      ],
      gracefulRampDown: "5s",
      exec: "tenantResolutionBurst",
    },
    api_rate_limit_check: {
      executor: "shared-iterations",
      vus: 10,
      iterations: 60,
      maxDuration: "20s",
      exec: "rateLimitCheck",
    },
  },
  thresholds: {
    http_req_duration: ["p(95)<500"],
    "checks{scenario:health_probe_steady}": ["rate>0.99"],
    "checks{scenario:tenant_resolution_burst}": ["rate>0.95"],
  },
};

const BASE_URL = __ENV.BASE_URL || "http://localhost:3000";
const TENANT_SUBDOMAIN = __ENV.TENANT_SUBDOMAIN || "demo";

export function healthProbe() {
  const res = http.get(`${BASE_URL}/api/health`);
  check(res, {
    "health status is 200 or 429": (r) => r.status === 200 || r.status === 429,
    "health p95 latency under 500ms": (r) => r.timings.duration < 500,
  });
  sleep(0.1);
}

export function tenantResolutionBurst() {
  const res = http.get(
    `${BASE_URL}/api/tenant/resolve?subdomain=${encodeURIComponent(TENANT_SUBDOMAIN)}`,
  );
  check(res, {
    "tenant resolve responds without 500": (r) => r.status < 500,
    "tenant resolve under 500ms": (r) => r.timings.duration < 500,
  });
  sleep(0.1);
}

export function rateLimitCheck() {
  const payload = JSON.stringify({
    errorName: "LoadTestProbe",
    errorMessage: "k6 rate limit verification",
  });
  const res = http.post(`${BASE_URL}/api/log-error`, payload, {
    headers: { "Content-Type": "application/json" },
  });
  check(res, {
    "log-error returns 200 or 429 (rate-limited)": (r) => r.status === 200 || r.status === 429,
  });
}

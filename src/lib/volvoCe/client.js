const tokenUrl = "https://login.microsoftonline.com/f25493ae-1c98-41d7-8a33-0be75f5fe603/oauth2/v2.0/token";
const fleetUrl = "https://api-awe.volvo.com/vce/cs/extendedasset/v2/fleet/";

async function request(stage, url, options, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, {
      ...options, redirect: "error", signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw new Error(stage + " request failed or timed out");
  }
  if (!response.ok) throw new Error(stage + " HTTP " + response.status);
  try {
    return await response.json();
  } catch {
    throw new Error(stage + " returned invalid JSON");
  }
}

async function getFleetPage(page = 1, env = process.env, fetchImpl = fetch) {
  if (!Number.isSafeInteger(page) || page < 1) throw new Error("Invalid page");
  const required = ["CLIENT_ID", "CLIENT_SECRET", "SCOPE", "API_KEY", "API_SECRET"];
  const missing = required.map(key => "VOLVO_CE_" + key).filter(key => !env[key]?.trim());
  if (missing.length) throw new Error("Missing settings: " + missing.join(", "));

  const token = await request("Volvo CE OAuth", tokenUrl, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: env.VOLVO_CE_CLIENT_ID,
      client_secret: env.VOLVO_CE_CLIENT_SECRET,
      scope: env.VOLVO_CE_SCOPE.trim(),
    }),
  }, fetchImpl);
  if (typeof token?.access_token !== "string" || !token.access_token.trim()) {
    throw new Error("Missing Volvo CE access token");
  }
  const fleet = await request("Volvo CE fleet", fleetUrl + page, {
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + token.access_token,
      "x-gw-client-id": env.VOLVO_CE_API_KEY,
      "x-gw-client-secret": env.VOLVO_CE_API_SECRET,
    },
  }, fetchImpl);
  if (!Array.isArray(fleet?.equipment)) throw new Error("Missing Volvo CE equipment array");
  return fleet;
}

module.exports = { getFleetPage };

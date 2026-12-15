import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const APIFY_TOKEN = Deno.env.get("APIFY_API_TOKEN");
const ACTOR_ID = "compass~crawler-google-places";
const MAX_PLACES_PER_SEARCH = 25;
const MAX_RUN_CHARGE_USD = "0.50";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

async function makeRadiusPolygon(location: string, radiusKm: number) {
  const query = new URLSearchParams({ q: location, format: "jsonv2", limit: "1", countrycodes: "br" });
  const geoResponse = await fetch("https://nominatim.openstreetmap.org/search?" + query.toString(), {
    headers: { "User-Agent": "WaveProspecting/1.0 (business prospecting app)" },
  });
  if (!geoResponse.ok) throw new Error("Não foi possível localizar essa região para aplicar o raio.");
  const matches = await geoResponse.json();
  if (!Array.isArray(matches) || !matches[0]) throw new Error("Região não encontrada. Tente informar cidade e estado.");
  const lat = Number(matches[0].lat);
  const lon = Number(matches[0].lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error("Coordenadas inválidas para a região informada.");

  const ring: number[][] = [];
  const earthRadiusKm = 6371.0088;
  const angularRadius = radiusKm / earthRadiusKm;
  const lat1 = lat * Math.PI / 180;
  const lon1 = lon * Math.PI / 180;
  for (let i = 0; i <= 48; i++) {
    const bearing = (2 * Math.PI * i) / 48;
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(angularRadius) + Math.cos(lat1) * Math.sin(angularRadius) * Math.cos(bearing));
    const lon2 = lon1 + Math.atan2(Math.sin(bearing) * Math.sin(angularRadius) * Math.cos(lat1), Math.cos(angularRadius) - Math.sin(lat1) * Math.sin(lat2));
    ring.push([((lon2 * 180 / Math.PI + 540) % 360) - 180, lat2 * 180 / Math.PI]);
  }
  return { type: "Polygon", coordinates: [ring] };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  if (!APIFY_TOKEN) return json({ error: "APIFY_API_TOKEN não configurado no Supabase." }, 500);

  try {
    const body = await req.json();
    const action = body?.action;

    if (action === "balance") {
      const response = await fetch("https://api.apify.com/v2/users/me/limits", {
        headers: { "Authorization": `Bearer ${APIFY_TOKEN}` },
      });
      const result = await response.json();
      if (!response.ok) {
        return json({
          error: "Não foi possível consultar o saldo da Apify.",
          details: result?.error?.message ?? "A API da Apify recusou a consulta.",
          providerStatus: response.status,
        }, response.status);
      }

      const data = result?.data ?? {};
      const limitUsd = Number(data?.limits?.maxMonthlyUsageUsd);
      const usedUsd = Number(data?.current?.monthlyUsageUsd);
      const hasLimit = Number.isFinite(limitUsd);
      const hasUsage = Number.isFinite(usedUsd);
      return json({
        ok: true,
        balance: {
          limitUsd: hasLimit ? limitUsd : null,
          usedUsd: hasUsage ? usedUsd : null,
          remainingUsd: hasLimit && hasUsage ? Math.max(0, limitUsd - usedUsd) : null,
          monthlyUsageCycle: data?.monthlyUsageCycle ?? null,
          plan: data?.plan ?? null,
          updatedAt: new Date().toISOString(),
        },
      });
    }

    if (action === "geocode") {
      const locationQuery = typeof body.locationQuery === "string" ? body.locationQuery.trim() : "";
      if (!locationQuery) return json({ error: "Informe uma cidade ou região." }, 400);
      const query = new URLSearchParams({ q: locationQuery, format: "jsonv2", limit: "1", countrycodes: "br" });
      const response = await fetch("https://nominatim.openstreetmap.org/search?" + query.toString(), {
        headers: { "User-Agent": "WaveProspecting/1.0 (business prospecting app)" },
      });
      if (!response.ok) return json({ error: "Não foi possível localizar a região." }, 502);
      const matches = await response.json();
      if (!Array.isArray(matches) || !matches[0]) return json({ error: "Região não encontrada. Informe cidade e estado." }, 404);
      return json({ ok: true, location: { lat: Number(matches[0].lat), lng: Number(matches[0].lon), displayName: matches[0].display_name } });
    }

    if (action === "density-start") {
      const locationQuery = typeof body.locationQuery === "string" ? body.locationQuery.trim() : "";
      const searchStringsArray = Array.isArray(body.searchStringsArray)
        ? [...new Set(body.searchStringsArray.filter((v: unknown) => typeof v === "string" && v.trim()).map((v: string) => v.trim()))].slice(0, 6)
        : [];
      const radiusKm = Number(body.radiusKm);
      if (!locationQuery || searchStringsArray.length < 1) return json({ error: "Informe uma região e ao menos um tipo de comércio." }, 400);
      if (!Number.isInteger(radiusKm) || radiusKm < 1 || radiusKm > 25) return json({ error: "O raio deve ser entre 1 e 25 km." }, 400);

      const customGeolocation = await makeRadiusPolygon(locationQuery, radiusKm);
      const densityMaxPlacesPerSearch = 20;
      const densityMaxChargeUsd = "0.50";
      const response = await fetch(`https://api.apify.com/v2/acts/${ACTOR_ID}/runs?maxTotalChargeUsd=${densityMaxChargeUsd}`, {
        method: "POST",
        headers: { "Authorization": `Bearer ${APIFY_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          searchStringsArray,
          countryCode: "BR",
          customGeolocation,
          maxCrawledPlacesPerSearch: densityMaxPlacesPerSearch,
          language: "pt-BR",
          scrapeSocialMediaProfiles: { facebooks: false, instagrams: false, youtubes: false, tiktoks: false, twitters: false },
          maximumLeadsEnrichmentRecords: 0,
          maxCompetitorsToAnalyze: 0,
          maxReviews: 0,
          maxImages: 0,
        }),
      });
      const result = await response.json();
      if (!response.ok) return json({ error: "A Apify não aceitou o mapeamento da região.", providerStatus: response.status, details: result?.error?.message ?? result?.message ?? "Erro no Actor." }, response.status);
      return json({
        ok: true,
        runId: result.data?.id,
        status: result.data?.status,
        datasetId: result.data?.defaultDatasetId,
        maxPlacesPerCategory: densityMaxPlacesPerSearch,
        categories: searchStringsArray,
        maxChargeUsd: densityMaxChargeUsd,
        radiusKm,
        message: "Mapeamento comercial iniciado.",
      }, 202);
    }

    if (action === "start") {
      const locationQuery = typeof body.locationQuery === "string" ? body.locationQuery.trim() : "";
      const searchStringsArray = Array.isArray(body.searchStringsArray)
        ? body.searchStringsArray.filter((v: unknown) => typeof v === "string" && v.trim()).slice(0, 1)
        : [];
      const radiusKm = Number(body.radiusKm);
      if (!locationQuery || searchStringsArray.length !== 1) return json({ error: "Informe uma região e exatamente um nicho." }, 400);
      if (!Number.isInteger(radiusKm) || radiusKm < 1 || radiusKm > 25) return json({ error: "O raio deve ser entre 1 e 25 km." }, 400);

      const customGeolocation = await makeRadiusPolygon(locationQuery, radiusKm);
      const response = await fetch(`https://api.apify.com/v2/acts/${ACTOR_ID}/runs?maxTotalChargeUsd=${MAX_RUN_CHARGE_USD}`, {
        method: "POST",
        headers: { "Authorization": `Bearer ${APIFY_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          searchStringsArray,
          countryCode: "BR",
          customGeolocation,
          maxCrawledPlacesPerSearch: MAX_PLACES_PER_SEARCH,
          language: "pt-BR",
          scrapeSocialMediaProfiles: { facebooks: false, instagrams: false, youtubes: false, tiktoks: false, twitters: false },
          maximumLeadsEnrichmentRecords: 0,
          maxCompetitorsToAnalyze: 0,
          maxReviews: 0,
          maxImages: 0,
        }),
      });
      const result = await response.json();
      if (!response.ok) return json({ error: "A Apify não aceitou a execução.", providerStatus: response.status, details: result?.error?.message ?? result?.message ?? "Erro no Actor." }, response.status);
      return json({ ok: true, runId: result.data?.id, status: result.data?.status, datasetId: result.data?.defaultDatasetId, maxPlaces: MAX_PLACES_PER_SEARCH, maxChargeUsd: MAX_RUN_CHARGE_USD, radiusKm, message: "Pesquisa iniciada dentro do raio selecionado." }, 202);
    }

    if (action === "status") {
      const runId = typeof body.runId === "string" ? body.runId.trim() : "";
      if (!runId) return json({ error: "Informe runId." }, 400);
      const response = await fetch(`https://api.apify.com/v2/actor-runs/${encodeURIComponent(runId)}`, { headers: { "Authorization": `Bearer ${APIFY_TOKEN}` } });
      const result = await response.json();
      if (!response.ok) return json({ error: "Não foi possível consultar a execução.", details: result?.error?.message ?? "Erro na Apify." }, response.status);
      return json({ ok: true, runId: result.data?.id, status: result.data?.status, datasetId: result.data?.defaultDatasetId });
    }

    if (action === "results") {
      const datasetId = typeof body.datasetId === "string" ? body.datasetId.trim() : "";
      if (!datasetId) return json({ error: "Informe datasetId." }, 400);
      const requestedLimit = Number(body.maxItems);
      const resultLimit = Number.isInteger(requestedLimit) ? Math.min(120, Math.max(1, requestedLimit)) : MAX_PLACES_PER_SEARCH;
      const response = await fetch(`https://api.apify.com/v2/datasets/${encodeURIComponent(datasetId)}/items?format=json&clean=true&limit=${resultLimit}`, { headers: { "Authorization": `Bearer ${APIFY_TOKEN}` } });
      const result = await response.json();
      if (!response.ok) return json({ error: "Não foi possível buscar os resultados.", details: result?.error?.message ?? "Erro na Apify." }, response.status);
      return json({ ok: true, count: Array.isArray(result) ? result.length : 0, results: Array.isArray(result) ? result : [] });
    }

    return json({ error: "Ação inválida. Use start, status ou results." }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Erro inesperado na integração." }, 500);
  }
});
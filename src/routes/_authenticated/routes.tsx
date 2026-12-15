import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { MapPin, Route as RouteIcon, ExternalLink, RefreshCw, ArrowUp, ArrowDown, Navigation, Phone, Search, Loader2, Building2, MapPinned, Crosshair, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

type Place = Record<string, any> & { _wave_removed?: boolean; _wave_route_selected?: boolean; _wave_route_order?: number };
type SavedSearch = { id: string; location_query: string; search_terms: string[]; status: string; results: Place[]; created_at: string; apify_run_id?: string | null; dataset_id?: string | null; error_message?: string | null };
type RoutePlace = { key: string; searchId: string; index: number; place: Place; locationQuery: string };
type Geo = { lat: number; lng: number; displayName?: string };
type Cluster = { key: string; lat: number; lng: number; places: Place[] };
const db = supabase as any;
const DENSITY_TAG = "__wave_density_v1";
const RADIUS_TAG = "__wave_radius_km:";
const CENTER_TAG = "__wave_center:";

const CATEGORIES = [
  { id: "restaurantes", label: "Restaurantes e bares" },
  { id: "lojas", label: "Lojas e comércio" },
  { id: "cafeterias", label: "Cafés e padarias" },
  { id: "saloes de beleza", label: "Salões e barbearias" },
  { id: "clinicas", label: "Clínicas e saúde" },
  { id: "oficinas", label: "Oficinas e automotivo" },
];

function nameOf(place: Place) { return String(place.title || place.name || "Estabelecimento sem nome"); }
function addressOf(place: Place) { return String(place.address || place.street || place.fullAddress || "").trim(); }
function phoneOf(place: Place) { return String(place.phone || "").trim(); }
function coordsOf(place: Place): Geo | null {
  const lat = Number(place.location?.lat ?? place.latitude ?? place.lat);
  const lng = Number(place.location?.lng ?? place.longitude ?? place.lng ?? place.longtitude);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}
function destinationOf(place: Place) {
  const coords = coordsOf(place);
  return coords ? coords.lat + "," + coords.lng : [nameOf(place), addressOf(place)].filter(Boolean).join(", ");
}
function radiusOf(search: SavedSearch) {
  const tag = (search.search_terms || []).find(term => term.startsWith(RADIUS_TAG));
  return tag ? Number(tag.slice(RADIUS_TAG.length)) : 5;
}
function centerOf(search: SavedSearch): Geo | null {
  const tag = (search.search_terms || []).find(term => term.startsWith(CENTER_TAG));
  if (!tag) return null;
  const [lat, lng] = tag.slice(CENTER_TAG.length).split(",").map(Number);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}
function streetOf(place: Place) {
  const raw = addressOf(place);
  if (!raw) return "Rua não identificada";
  const first = raw.split(",")[0].trim();
  return first.replace(/\s+\d+[A-Za-zºª/-]*$/, "").trim() || "Rua não identificada";
}
function clusterPlaces(places: Place[]): Cluster[] {
  const groups = new Map<string, Place[]>();
  for (const place of places) {
    const coords = coordsOf(place);
    if (!coords) continue;
    const key = Math.round(coords.lat / 0.003) + ":" + Math.round(coords.lng / 0.003);
    groups.set(key, [...(groups.get(key) || []), place]);
  }
  return [...groups.entries()].map(([key, items]) => {
    const coords = items.map(coordsOf).filter(Boolean) as Geo[];
    return { key, lat: coords.reduce((s, p) => s + p.lat, 0) / coords.length, lng: coords.reduce((s, p) => s + p.lng, 0) / coords.length, places: items };
  }).sort((a, b) => b.places.length - a.places.length);
}
function mapSearchUrl(lat: number, lng: number) {
  return "https://www.google.com/maps/search/estabelecimentos/@" + lat + "," + lng + ",16z";
}
function osmEmbed(center: Geo, radiusKm: number) {
  const latDelta = radiusKm / 90;
  const lngDelta = radiusKm / (111 * Math.max(0.2, Math.cos(center.lat * Math.PI / 180)));
  const bbox = [center.lng - lngDelta, center.lat - latDelta, center.lng + lngDelta, center.lat + latDelta].join("%2C");
  return "https://www.openstreetmap.org/export/embed.html?bbox=" + bbox + "&layer=mapnik&marker=" + center.lat + "%2C" + center.lng;
}

export const Route = createFileRoute("/_authenticated/routes")({
  ssr: false,
  head: () => ({ meta: [{ title: "Rotas — Wave" }, { name: "description", content: "Descubra concentrações de comércios e planeje visitas comerciais." }] }),
  component: RoutesPage,
});

function RoutesPage() {
  const [searches, setSearches] = useState<SavedSearch[]>([]);
  const [loading, setLoading] = useState(true);
  const [origin, setOrigin] = useState("");
  const [saving, setSaving] = useState(false);
  const [region, setRegion] = useState("Piraquara, Paraná, Brasil");
  const [radiusKm, setRadiusKm] = useState("5");
  const [categories, setCategories] = useState<string[]>(["restaurantes", "lojas", "cafeterias", "saloes de beleza", "clinicas", "oficinas"]);
  const [searching, setSearching] = useState(false);
  const [activeId, setActiveId] = useState("");
  const [geo, setGeo] = useState<Geo | null>(null);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await db.from("wave_prospecting_searches")
      .select("id, location_query, search_terms, status, results, created_at, apify_run_id, dataset_id, error_message")
      .eq("status", "succeeded").order("created_at", { ascending: false }).limit(100);
    if (error) toast.error("Não foi possível carregar os estabelecimentos salvos.");
    else setSearches((data ?? []) as SavedSearch[]);
    setLoading(false);
  }, []);

  const loadDensity = useCallback(async () => {
    const { data, error } = await db.from("wave_prospecting_searches")
      .select("id, location_query, search_terms, status, results, created_at, apify_run_id, dataset_id, error_message")
      .contains("search_terms", [DENSITY_TAG]).order("created_at", { ascending: false }).limit(30);
    if (!error) {
      const rows = (data ?? []) as SavedSearch[];
      setSearches(current => [...current.filter(item => !item.search_terms?.includes(DENSITY_TAG)), ...rows]
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()));
      if (!activeId && rows[0]) setActiveId(rows[0].id);
    }
  }, [activeId]);

  useEffect(() => { void load(); void loadDensity(); }, [load, loadDensity]);

  const densitySearches = useMemo(() => searches.filter(item => item.search_terms?.includes(DENSITY_TAG)), [searches]);
  const activeSearch = densitySearches.find(item => item.id === activeId) || densitySearches[0] || null;
  const allPlaces = useMemo(() => (activeSearch?.results || []).filter(place => !place._wave_removed), [activeSearch]);
  const withCoordinates = useMemo(() => allPlaces.filter(place => coordsOf(place)), [allPlaces]);
  const clusters = useMemo(() => clusterPlaces(allPlaces), [allPlaces]);
  const streetRanking = useMemo(() => {
    const groups = new Map<string, Place[]>();
    for (const place of allPlaces) {
      const key = streetOf(place);
      groups.set(key, [...(groups.get(key) || []), place]);
    }
    return [...groups.entries()].map(([street, places]) => ({ street, places }))
      .sort((a, b) => b.places.length - a.places.length).slice(0, 8);
  }, [allPlaces]);
  const center = activeSearch ? centerOf(activeSearch) : null;
  const radius = activeSearch ? radiusOf(activeSearch) : Number(radiusKm);
  const selected = useMemo(() => allPlaces
    .map((place, index) => ({ place, index, key: (activeSearch?.id || "") + ":" + index }))
    .filter(item => item.place._wave_route_selected)
    .sort((a, b) => Number(a.place._wave_route_order || 0) - Number(b.place._wave_route_order || 0)), [allPlaces, activeSearch]);

  const updateResults = async (search: SavedSearch, results: Place[]) => {
    const { error } = await db.from("wave_prospecting_searches").update({ results, result_count: results.length, updated_at: new Date().toISOString() }).eq("id", search.id);
    if (error) { toast.error("Não foi possível salvar a alteração."); return; }
    setSearches(current => current.map(item => item.id === search.id ? { ...item, results } : item));
  };

  const pollRun = async (search: SavedSearch, wait: boolean) => {
    if (!search.apify_run_id) return;
    const attempts = wait ? 24 : 1;
    for (let i = 0; i < attempts; i++) {
      const status = await supabase.functions.invoke("wave-apify-prospecting", { body: { action: "status", runId: search.apify_run_id } });
      if (status.error || !status.data?.ok) { toast.error(status.data?.error || status.error?.message || "Falha ao consultar a coleta."); return; }
      const state = String(status.data.status || "").toUpperCase();
      const datasetId = status.data.datasetId || search.dataset_id;
      if (state === "SUCCEEDED") {
        if (!datasetId) { await db.from("wave_prospecting_searches").update({ status: "failed", error_message: "Coleta concluída sem dataset." }).eq("id", search.id); toast.error("A coleta terminou sem resultados."); return; }
        const response = await supabase.functions.invoke("wave-apify-prospecting", { body: { action: "results", datasetId, maxItems: 120 } });
        if (response.error || !response.data?.ok) { toast.error(response.data?.error || response.error?.message || "Não foi possível recuperar os comércios."); return; }
        const results = (Array.isArray(response.data.results) ? response.data.results : []).map((place: Place) => ({ ...place, _wave_status: place._wave_status || "available", _wave_removed: false }));
        const { error } = await db.from("wave_prospecting_searches").update({ status: "succeeded", dataset_id: datasetId, results, result_count: results.length, completed_at: new Date().toISOString(), error_message: null, updated_at: new Date().toISOString() }).eq("id", search.id);
        if (error) toast.error("Os resultados foram coletados, mas não foi possível salvá-los.");
        else { toast.success(results.length + " estabelecimentos mapeados e salvos."); await loadDensity(); }
        return;
      }
      if (["FAILED", "ABORTED", "TIMED-OUT"].includes(state)) {
        await db.from("wave_prospecting_searches").update({ status: "failed", error_message: "Coleta terminou com status " + state }).eq("id", search.id);
        toast.error("A coleta não foi concluída."); await loadDensity(); return;
      }
      if (!wait) return;
      await new Promise(resolve => window.setTimeout(resolve, 5000));
    }
    toast.info("O mapeamento ainda está processando. Ele ficou salvo e pode ser retomado.");
  };

  const startDensitySearch = async (event: React.FormEvent) => {
    event.preventDefault();
    if (searching || !region.trim() || categories.length === 0) return;
    setSearching(true);
    try {
      const { data: auth, error: authError } = await supabase.auth.getUser();
      if (authError || !auth.user) throw new Error("Entre novamente na Wave para iniciar o mapeamento.");
      const geocode = await supabase.functions.invoke("wave-apify-prospecting", { body: { action: "geocode", locationQuery: region.trim() } });
      if (geocode.error || !geocode.data?.ok) throw new Error(geocode.data?.error || geocode.error?.message || "Não foi possível localizar a região.");
      const point = geocode.data.location as Geo;
      setGeo(point);
      const radiusValue = Number(radiusKm);
      const terms = [DENSITY_TAG, RADIUS_TAG + radiusValue, CENTER_TAG + point.lat + "," + point.lng, ...categories];
      const { data: row, error: insertError } = await db.from("wave_prospecting_searches").insert({
        user_id: auth.user.id, location_query: region.trim(), search_terms: terms, status: "queued", max_charge_usd: 0.50,
      }).select().single();
      if (insertError) throw insertError;
      const started = await supabase.functions.invoke("wave-apify-prospecting", {
        body: { action: "density-start", locationQuery: region.trim(), searchStringsArray: categories, radiusKm: radiusValue },
      });
      if (started.error || !started.data?.ok || !started.data.runId) {
        await db.from("wave_prospecting_searches").update({ status: "failed", error_message: started.data?.error || started.error?.message || "Falha ao iniciar." }).eq("id", row.id);
        throw new Error(started.data?.error || started.error?.message || "Não foi possível iniciar o mapeamento.");
      }
      const { error: saveError } = await db.from("wave_prospecting_searches").update({ status: "running", apify_run_id: started.data.runId, dataset_id: started.data.datasetId || null }).eq("id", row.id);
      if (saveError) throw saveError;
      const saved = { ...row, status: "running", apify_run_id: started.data.runId, dataset_id: started.data.datasetId || null } as SavedSearch;
      setActiveId(row.id);
      setSearches(current => [saved, ...current]);
      await pollRun(saved, true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Erro inesperado ao mapear a região.");
    } finally {
      await loadDensity();
      setSearching(false);
    }
  };

  const toggleCategory = (value: string) => setCategories(current => current.includes(value) ? current.filter(item => item !== value) : [...current, value]);

  const saveSelections = async (next: Place[]) => {
    if (!activeSearch) return;
    setSaving(true);
    await updateResults(activeSearch, next);
    setSaving(false);
  };
  const toggleRoute = (index: number, checked: boolean) => {
    if (!activeSearch) return;
    if (checked && selected.length >= 10) { toast.info("Selecione até 10 paradas por rota para manter compatibilidade com o Google Maps."); return; }
    const next = [...allPlaces];
    const nextOrder = checked ? Math.max(0, ...selected.map(item => Number(item.place._wave_route_order || 0))) + 1 : 0;
    next[index] = { ...next[index], _wave_route_selected: checked, _wave_route_order: checked ? nextOrder : undefined };
    void saveSelections(next);
  };
  const moveStop = (key: string, direction: -1 | 1) => {
    if (!activeSearch) return;
    const order = selected.map(item => item.key);
    const index = order.indexOf(key), target = index + direction;
    if (index < 0 || target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    const next = [...allPlaces];
    order.forEach((entryKey, i) => {
      const placeIndex = Number(entryKey.split(":").pop());
      next[placeIndex] = { ...next[placeIndex], _wave_route_order: i + 1 };
    });
    void saveSelections(next);
  };
  const routeUrl = useMemo(() => {
    if (!selected.length) return "";
    const params = new URLSearchParams({ api: "1", destination: destinationOf(selected[selected.length - 1].place), travelmode: "driving" });
    if (origin.trim()) params.set("origin", origin.trim());
    const waypoints = selected.slice(0, -1).map(item => destinationOf(item.place));
    if (waypoints.length) params.set("waypoints", waypoints.join("|"));
    return "https://www.google.com/maps/dir/?" + params.toString();
  }, [selected, origin]);

  return (
    <main className="min-h-[calc(100vh-3.5rem)] bg-[#f6f9fd] px-4 py-7 text-slate-800 sm:px-7 sm:py-10">
      <div className="mx-auto max-w-[1450px]">
        <div className="mb-7">
          <p className="text-xs font-bold uppercase tracking-[.2em] text-[#2998c9]">Inteligência de campo · Wave</p>
          <h1 className="mt-2 text-3xl font-bold sm:text-4xl">Rotas e concentração comercial</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">Descubra onde há mais estabelecimentos próximos, priorize ruas e avenidas e organize a equipe para vender suas plaquinhas NFC.</p>
        </div>

        <section className="mb-6 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm sm:p-6">
          <div className="mb-4 flex items-center gap-3"><div className="rounded-xl bg-cyan-50 p-3 text-[#2998c9]"><Crosshair className="size-5" /></div><div><h2 className="text-xl font-bold">Mapear uma região</h2><p className="text-sm text-slate-500">A Wave procura comércios em várias categorias e identifica os pontos de maior concentração.</p></div></div>
          <form onSubmit={startDensitySearch} className="space-y-4">
            <div className="grid gap-3 md:grid-cols-[1.4fr_180px_auto]">
              <label className="text-sm font-semibold">Cidade, bairro ou ponto de referência<input value={region} onChange={event => setRegion(event.target.value)} placeholder="Ex.: Centro, Piraquara - PR" required className="mt-1 h-11 w-full rounded-lg border border-slate-200 px-3 font-normal outline-none focus:border-sky-400" /></label>
              <label className="text-sm font-semibold">Raio da região<select value={radiusKm} onChange={event => setRadiusKm(event.target.value)} className="mt-1 h-11 w-full rounded-lg border border-slate-200 bg-white px-3 font-normal">{[1,2,3,5,8,10,15,25].map(km => <option key={km} value={km}>{km} km</option>)}</select></label>
              <button disabled={searching || categories.length === 0} className="mt-auto inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#20cbb6] via-[#2998d8] to-[#6554e8] px-5 text-sm font-semibold text-white disabled:opacity-50">{searching ? <><Loader2 className="size-4 animate-spin" /> Mapeando região...</> : <><Search className="size-4" /> Encontrar concentrações</>}</button>
            </div>
            <div><p className="mb-2 text-sm font-semibold">Quais tipos de comércio procurar?</p><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{CATEGORIES.map(item => <label key={item.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 py-2.5 text-sm hover:bg-slate-50"><input type="checkbox" checked={categories.includes(item.id)} onChange={() => toggleCategory(item.id)} className="size-4 accent-sky-600" />{item.label}</label>)}</div></div>
            <p className="text-xs leading-5 text-slate-500">A coleta busca até 20 resultados por categoria (máximo de 120). O raio é aplicado ao redor do ponto geográfico encontrado para a região. Cada mapeamento tem limite de cobrança configurado de US$ 0,50 na execução da Apify.</p>
          </form>
        </section>

        {densitySearches.length > 0 && <div className="mb-5 flex flex-wrap items-center gap-3"><label className="text-sm font-semibold">Mapeamentos salvos<select value={activeSearch?.id || ""} onChange={event => setActiveId(event.target.value)} className="ml-2 h-10 max-w-[min(80vw,520px)] rounded-lg border border-slate-200 bg-white px-3 font-normal">{densitySearches.map(item => <option key={item.id} value={item.id}>{item.location_query} · {new Date(item.created_at).toLocaleString("pt-BR")}</option>)}</select></label><button onClick={() => { void load(); void loadDensity(); }} className="inline-flex h-9 items-center gap-2 rounded-lg border bg-white px-3 text-xs font-semibold"><RefreshCw className="size-3.5" /> Atualizar</button></div>}

        {activeSearch && activeSearch.status !== "succeeded" && <section className="mb-6 rounded-2xl border border-amber-200 bg-amber-50 p-5"><div className="flex items-center gap-2 font-semibold text-amber-900">{activeSearch.status === "failed" ? "Mapeamento não concluído" : <><Loader2 className="size-4 animate-spin" /> Mapeamento em andamento</>}</div><p className="mt-1 text-sm text-amber-800">{activeSearch.error_message || "A coleta está sendo processada. Os resultados serão salvos automaticamente."}</p>{activeSearch.status === "running" && <button onClick={() => void pollRun(activeSearch, true)} className="mt-3 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-900">Retomar coleta</button>}</section>}

        {activeSearch?.status === "succeeded" && <>
          <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Metric icon={<Building2 className="size-5" />} label="Comércios encontrados" value={allPlaces.length} />
            <Metric icon={<MapPinned className="size-5" />} label="Com coordenadas" value={withCoordinates.length} />
            <Metric icon={<Sparkles className="size-5" />} label="Áreas de concentração" value={clusters.filter(item => item.places.length >= 2).length} />
            <Metric icon={<RouteIcon className="size-5" />} label="Selecionados para rota" value={selected.length} />
          </div>

          <section className="mb-6 grid gap-5 xl:grid-cols-[1.3fr_1fr]">
            <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="border-b px-5 py-4"><h2 className="font-bold">Mapa da região pesquisada</h2><p className="mt-1 text-xs text-slate-500">{activeSearch.location_query} · raio de {radius} km</p></div>
              {center ? <iframe title="Mapa da região" src={osmEmbed(center, radius)} className="h-[390px] w-full border-0" loading="lazy" /> : <div className="p-8 text-sm text-slate-500">Centro do mapa não disponível para esta pesquisa.</div>}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3"><p className="text-xs text-slate-500">Mapa de ruas OpenStreetMap. Os pontos e rankings ao lado são calculados com os comércios retornados na coleta.</p>{center && <a href={mapSearchUrl(center.lat, center.lng)} target="_blank" rel="noreferrer" className="text-xs font-semibold text-sky-700 hover:underline">Abrir no Google Maps <ExternalLink className="inline size-3" /></a>}</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="font-bold">Onde há mais comércios</h2><p className="mt-1 text-xs text-slate-500">Agrupamento aproximado por proximidade geográfica (células de cerca de 300 m).</p>
              {clusters.length ? <div className="mt-4 space-y-2">{clusters.slice(0,6).map((item,index) => <div key={item.key} className="flex items-center gap-3 rounded-xl border border-slate-100 p-3"><span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-sky-50 text-sm font-bold text-sky-700">{index+1}</span><div className="min-w-0 flex-1"><p className="text-sm font-semibold">{item.places.length} estabelecimentos próximos</p><p className="truncate text-xs text-slate-500">{item.places.slice(0,2).map(nameOf).join(" · ")}</p></div><a href={mapSearchUrl(item.lat,item.lng)} target="_blank" rel="noreferrer" title="Ver concentração no Google Maps" className="rounded-lg p-2 text-sky-700 hover:bg-sky-50"><MapPin className="size-4" /></a></div>)}</div> : <p className="mt-4 text-sm text-slate-500">Não vieram coordenadas suficientes para agrupar os pontos.</p>}
            </div>
          </section>

          <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-4"><h2 className="text-lg font-bold">Ruas e avenidas prioritárias</h2><p className="text-xs text-slate-500">Ranking baseado no nome da via encontrado nos endereços retornados. Confira no mapa antes de sair para campo.</p></div>
            {streetRanking.length ? <div className="grid gap-3 md:grid-cols-2">{streetRanking.map((item,index) => <div key={item.street} className="flex items-center gap-3 rounded-xl border border-slate-100 p-3"><span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-cyan-50 text-sm font-bold text-cyan-800">{index+1}</span><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{item.street}</p><p className="text-xs text-slate-500">{item.places.length} estabelecimento(s) localizado(s)</p></div><a href={item.places[0] ? "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(item.street + ", " + activeSearch.location_query) : "#"} target="_blank" rel="noreferrer" className="text-xs font-semibold text-sky-700 hover:underline">Ver via</a></div>)}</div> : <p className="text-sm text-slate-500">Não foi possível identificar vias nos endereços coletados.</p>}
          </section>

          <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-lg font-bold">Comércios encontrados</h2><p className="text-xs text-slate-500">Marque os estabelecimentos que a equipe pretende visitar.</p></div><button onClick={() => setShowAll(value => !value)} className="text-xs font-semibold text-sky-700 hover:underline">{showAll ? "Mostrar menos" : "Mostrar todos"}</button></div>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{(showAll ? allPlaces : allPlaces.slice(0,18)).map((place,index) => <label key={String(place.placeId || place.cid || place.url || index)} className={"flex cursor-pointer gap-3 rounded-xl border p-4 " + (place._wave_route_selected ? "border-sky-300 bg-sky-50/50" : "border-slate-200 hover:bg-slate-50")}><input type="checkbox" checked={Boolean(place._wave_route_selected)} disabled={saving} onChange={event => toggleRoute(index,event.target.checked)} className="mt-1 size-4 accent-sky-600" /><div className="min-w-0 flex-1"><p className="font-semibold">{nameOf(place)}</p><p className="mt-1 text-xs text-slate-500">{place.categoryName || place.category || "Comércio"}</p>{addressOf(place) && <p className="mt-2 flex gap-1.5 text-xs text-slate-600"><MapPin className="size-3.5 shrink-0" />{addressOf(place)}</p>}{phoneOf(place) && <p className="mt-2 flex gap-1.5 text-xs text-slate-600"><Phone className="size-3.5" />{phoneOf(place)}</p>}</div></label>)}</div>
            {!showAll && allPlaces.length > 18 && <p className="mt-3 text-xs text-slate-500">Exibindo 18 de {allPlaces.length}. Clique em “Mostrar todos” para ver o restante.</p>}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-bold">Rota da equipe</h2><p className="text-sm text-slate-500">{selected.length} paradas selecionadas · seleção salva na Wave</p></div>{saving && <span className="text-xs text-slate-500">Salvando...</span>}</div>
            <label className="mt-4 block max-w-xl text-sm font-semibold">Ponto de partida (opcional)<input value={origin} onChange={event => setOrigin(event.target.value)} placeholder="Endereço da loja, escritório ou deixe vazio" className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 font-normal" /></label>
            {selected.length > 0 && <ol className="mt-4 space-y-2">{selected.map((item,index) => <li key={item.key} className="flex items-center gap-3 rounded-lg border p-3"><span className="flex size-7 items-center justify-center rounded-full bg-sky-50 text-xs font-bold text-sky-700">{index+1}</span><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{nameOf(item.place)}</p><p className="truncate text-xs text-slate-500">{addressOf(item.place)}</p></div><button onClick={() => moveStop(item.key,-1)} disabled={index===0 || saving} className="rounded p-1 disabled:opacity-30" aria-label="Mover para cima"><ArrowUp className="size-4" /></button><button onClick={() => moveStop(item.key,1)} disabled={index===selected.length-1 || saving} className="rounded p-1 disabled:opacity-30" aria-label="Mover para baixo"><ArrowDown className="size-4" /></button><button onClick={() => toggleRoute(item.index,false)} className="text-xs font-semibold text-rose-600">Retirar</button></li>)}</ol>}
            <div className="mt-4 flex flex-wrap items-center gap-3"><a href={routeUrl || undefined} target="_blank" rel="noreferrer" onClick={event => { if (!routeUrl) event.preventDefault(); }} className={"inline-flex h-11 items-center gap-2 rounded-lg px-5 text-sm font-semibold text-white " + (routeUrl ? "bg-gradient-to-r from-[#20cbb6] via-[#2998d8] to-[#6554e8]" : "pointer-events-none bg-slate-300")}><Navigation className="size-4" /> Abrir rota no Google Maps <ExternalLink className="size-4" /></a><span className="text-xs text-slate-500">Limite de 10 paradas por rota para compatibilidade.</span></div>
          </section>
        </>}

        {!activeSearch && <section className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center"><MapPin className="mx-auto size-9 text-slate-300" /><h2 className="mt-3 font-bold">Comece mapeando uma região</h2><p className="mt-1 text-sm text-slate-500">Informe uma cidade, bairro ou ponto de referência e escolha os tipos de comércio.</p></section>}
        <section className="mt-6 rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs leading-5 text-slate-500"><strong>Como interpretar:</strong> a Wave mostra concentrações e ruas com base nos estabelecimentos que o coletor encontrou. Não é uma medição oficial de fluxo de pedestres, não garante que todos os comércios da região foram encontrados e a ausência de um local não significa que ele não exista. Confira os pontos no mapa antes de deslocar a equipe.</p></section>
      </div>
    </main>
  );
}

function Metric({ icon, label, value }: { icon: React.ReactNode; label: string; value: number }) {
  return <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><div className="rounded-xl bg-sky-50 p-3 text-sky-700">{icon}</div><div><p className="text-xs text-slate-500">{label}</p><p className="mt-1 text-2xl font-bold tabular-nums">{value}</p></div></div>;
}

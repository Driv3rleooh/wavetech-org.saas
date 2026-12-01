import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { MapPin, Route as RouteIcon, ExternalLink, RefreshCw, ArrowUp, ArrowDown, Navigation, Phone } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

type Place = Record<string, any> & { _wave_removed?: boolean; _wave_route_selected?: boolean; _wave_route_order?: number };
type SavedSearch = { id: string; location_query: string; search_terms: string[]; status: string; results: Place[]; created_at: string };
type RoutePlace = { key: string; searchId: string; index: number; place: Place; locationQuery: string };

const db = supabase as any;

function nameOf(place: Place) {
  return String(place.title || place.name || "Estabelecimento sem nome");
}
function addressOf(place: Place) {
  return String(place.address || place.street || place.fullAddress || "").trim();
}
function coordinatesOf(place: Place): string | null {
  const lat = Number(place.location?.lat ?? place.latitude ?? place.lat);
  const lng = Number(place.location?.lng ?? place.longitude ?? place.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    ? lat + "," + lng
    : null;
}
function destinationOf(place: Place) {
  return coordinatesOf(place) || [nameOf(place), addressOf(place)].filter(Boolean).join(", ");
}

export const Route = createFileRoute("/_authenticated/routes")({
  ssr: false,
  head: () => ({ meta: [{ title: "Rotas — Wave" }, { name: "description", content: "Organize estabelecimentos salvos e gere rotas de visita no Google Maps." }] }),
  component: RoutesPage,
});

function RoutesPage() {
  const [searches, setSearches] = useState<SavedSearch[]>([]);
  const [loading, setLoading] = useState(true);
  const [origin, setOrigin] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await db.from("wave_prospecting_searches")
      .select("id, location_query, search_terms, status, results, created_at")
      .eq("status", "succeeded")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) {
      toast.error("Não foi possível carregar os estabelecimentos salvos.");
      setLoading(false);
      return;
    }
    setSearches((data ?? []) as SavedSearch[]);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const places = useMemo<RoutePlace[]>(() => searches.flatMap(search =>
    (search.results || []).flatMap((place, index) =>
      place && !place._wave_removed
        ? [{ key: search.id + ":" + index, searchId: search.id, index, place, locationQuery: search.location_query }]
        : []
    )
  ), [searches]);

  const selected = useMemo(() => places
    .filter(item => item.place._wave_route_selected)
    .sort((a, b) => Number(a.place._wave_route_order || 0) - Number(b.place._wave_route_order || 0)), [places]);

  const saveSelections = async (updates: Map<string, Place[]>) => {
    setSaving(true);
    try {
      for (const [id, results] of updates) {
        const { error } = await db.from("wave_prospecting_searches")
          .update({ results, updated_at: new Date().toISOString() }).eq("id", id);
        if (error) throw error;
      }
      await load();
    } catch {
      toast.error("Não foi possível salvar a seleção da rota.");
    } finally {
      setSaving(false);
    }
  };

  const togglePlace = async (item: RoutePlace, checked: boolean) => {
    if (checked && selected.length >= 10) {
      toast.info("Para manter compatibilidade com o Google Maps, selecione até 10 estabelecimentos por rota.");
      return;
    }
    const current = searches.find(search => search.id === item.searchId);
    if (!current) return;
    const results = [...(current.results || [])];
    const nextOrder = checked ? Math.max(0, ...selected.map(entry => Number(entry.place._wave_route_order || 0))) + 1 : 0;
    results[item.index] = {
      ...results[item.index],
      _wave_route_selected: checked,
      _wave_route_order: checked ? nextOrder : undefined,
    };
    await saveSelections(new Map([[current.id, results]]));
  };

  const moveSelected = async (key: string, direction: -1 | 1) => {
    const currentOrder = selected.map(item => item.key);
    const index = currentOrder.indexOf(key);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= currentOrder.length) return;
    [currentOrder[index], currentOrder[target]] = [currentOrder[target], currentOrder[index]];
    const affectedIds = new Set(currentOrder.map(placeKey => places.find(entry => entry.key === placeKey)?.searchId).filter(Boolean) as string[]);
    const bySearch = new Map<string, Place[]>();
    for (const search of searches) if (affectedIds.has(search.id)) bySearch.set(search.id, [...(search.results || [])]);
    currentOrder.forEach((placeKey, order) => {
      const item = places.find(entry => entry.key === placeKey);
      if (!item) return;
      const results = bySearch.get(item.searchId);
      if (results) results[item.index] = { ...results[item.index], _wave_route_order: order + 1 };
    });
    await saveSelections(bySearch);
  };

  const mapsUrl = useMemo(() => {
    if (!selected.length || selected.length > 10) return "";
    const params = new URLSearchParams({ api: "1", destination: destinationOf(selected[selected.length - 1].place), travelmode: "driving" });
    if (origin.trim()) params.set("origin", origin.trim());
    const waypoints = selected.slice(0, -1).map(item => destinationOf(item.place));
    if (waypoints.length) params.set("waypoints", waypoints.join("|"));
    return "https://www.google.com/maps/dir/?" + params.toString();
  }, [selected, origin]);

  return (
    <main className="min-h-[calc(100vh-3.5rem)] bg-[#f6f9fd] px-4 py-7 text-slate-800 sm:px-7 sm:py-10">
      <div className="mx-auto max-w-[1450px]">
        <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[.2em] text-[#2998c9]">Planejamento de visitas · Wave</p>
            <h1 className="mt-2 text-3xl font-bold sm:text-4xl">Rotas</h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">Marque os estabelecimentos que pretende abordar, organize a ordem das visitas e abra o trajeto no Google Maps.</p>
          </div>
          <button onClick={() => void load()} disabled={loading || saving} className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            <RefreshCw className={"size-4 " + (loading ? "animate-spin" : "")} /> Atualizar lista
          </button>
        </div>

        <section className="mb-6 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="rounded-xl bg-cyan-50 p-3 text-[#2998c9]"><RouteIcon className="size-5" /></div>
              <div><h2 className="text-lg font-bold">Sua rota de abordagem</h2><p className="text-sm text-slate-500">{selected.length} {selected.length === 1 ? "parada selecionada" : "paradas selecionadas"}</p></div>
            </div>
            {saving && <span className="text-xs font-medium text-slate-400">Salvando seleção...</span>}
          </div>
          <label className="mt-5 block max-w-xl text-sm font-semibold">Ponto de partida (opcional)
            <input value={origin} onChange={event => setOrigin(event.target.value)} placeholder="Deixe vazio para usar sua localização atual" className="mt-1 h-11 w-full rounded-lg border border-slate-200 bg-white px-3 font-normal outline-none focus:border-sky-400" />
          </label>
          {selected.length > 0 ? (
            <ol className="mt-5 space-y-2">
              {selected.map((item, index) => (
                <li key={item.key} className="flex items-center gap-3 rounded-xl border border-slate-200 p-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-sky-50 text-sm font-bold text-sky-700">{index + 1}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{nameOf(item.place)}</p>
                    <p className="truncate text-xs text-slate-500">{addressOf(item.place) || item.locationQuery}</p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button type="button" onClick={() => void moveSelected(item.key, -1)} disabled={index === 0 || saving} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label="Mover parada para cima"><ArrowUp className="size-4" /></button>
                    <button type="button" onClick={() => void moveSelected(item.key, 1)} disabled={index === selected.length - 1 || saving} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label="Mover parada para baixo"><ArrowDown className="size-4" /></button>
                    <button type="button" onClick={() => { const entry = places.find(place => place.key === item.key); if (entry) void togglePlace(entry, false); }} disabled={saving} className="rounded-lg px-2 text-xs font-semibold text-rose-600 hover:bg-rose-50">Retirar</button>
                  </div>
                </li>
              ))}
            </ol>
          ) : <p className="mt-5 rounded-xl border border-dashed border-slate-200 p-5 text-sm text-slate-500">Nenhum lugar selecionado. Marque os estabelecimentos na lista abaixo para montar sua rota.</p>}
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <a href={mapsUrl || undefined} target="_blank" rel="noreferrer" onClick={event => { if (!mapsUrl) event.preventDefault(); }} className={"inline-flex h-11 items-center gap-2 rounded-lg px-5 text-sm font-semibold text-white " + (mapsUrl ? "bg-gradient-to-r from-[#20cbb6] via-[#2998d8] to-[#6554e8] hover:opacity-90" : "pointer-events-none bg-slate-300")}>
              <Navigation className="size-4" /> Abrir rota no Google Maps <ExternalLink className="size-4" />
            </a>
            <p className="text-xs text-slate-500">A ordem definida acima será mantida no trajeto. O Maps calculará o percurso e o tempo estimado.</p>
          </div>
          {selected.length > 10 && <p className="mt-3 text-xs text-amber-700">O Google Maps pode limitar a quantidade de paradas, especialmente em celulares. Para maior compatibilidade, divida em rotas de até 10 estabelecimentos.</p>}
        </section>

        <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="text-xl font-bold">Estabelecimentos salvos</h2><p className="text-sm text-slate-500">Selecione os locais que deseja visitar. A seleção fica salva na Wave.</p></div>
            <span className="rounded-full bg-sky-50 px-3 py-1 text-xs font-bold text-sky-700">{places.length} disponíveis na lista</span>
          </div>
          {loading ? <div className="py-10 text-center text-sm text-slate-500">Carregando estabelecimentos salvos...</div> :
            places.length === 0 ? <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center"><MapPin className="mx-auto size-8 text-slate-300" /><p className="mt-3 font-semibold">Sua lista ainda está vazia</p><p className="mt-1 text-sm text-slate-500">Faça uma pesquisa na aba Prospecção para salvar estabelecimentos aqui.</p></div> :
            <div className="grid gap-3 md:grid-cols-2">
              {places.map(item => {
                const checked = Boolean(item.place._wave_route_selected);
                const phone = String(item.place.phone || "");
                return <label key={item.key} className={"flex cursor-pointer gap-3 rounded-xl border p-4 transition-colors " + (checked ? "border-sky-300 bg-sky-50/60" : "border-slate-200 hover:border-slate-300 hover:bg-slate-50")}>
                  <input type="checkbox" checked={checked} disabled={saving} onChange={event => void togglePlace(item, event.target.checked)} className="mt-1 size-4 accent-sky-600" />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-slate-800">{nameOf(item.place)}</p>
                    <p className="mt-1 flex items-start gap-1.5 text-xs text-slate-500"><MapPin className="mt-0.5 size-3.5 shrink-0" />{addressOf(item.place) || item.locationQuery}</p>
                    <p className="mt-2 text-[11px] font-medium text-slate-400">Pesquisa: {item.locationQuery}</p>
                    {phone && <p className="mt-2 flex items-center gap-1.5 text-xs text-slate-600"><Phone className="size-3.5" />{phone}</p>}
                  </div>
                </label>;
              })}
            </div>}
        </section>
      </div>
    </main>
  );
}

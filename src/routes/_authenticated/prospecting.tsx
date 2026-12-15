import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Search, MapPin, Phone, Globe, ExternalLink, RefreshCw, Trash2, CheckCircle2, Clock3, Building2, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

type LeadStatus = "available" | "contacted" | "not_fit";
type Place = Record<string, any> & { _wave_status?: LeadStatus; _wave_removed?: boolean };
type ApifyBalance = {
  limitUsd: number | null;
  usedUsd: number | null;
  remainingUsd: number | null;
  monthlyUsageCycle: { startAt?: string; endAt?: string } | null;
  plan: { description?: string; id?: string; monthlyUsageCreditsUsd?: number } | null;
  updatedAt: string;
};

type SavedSearch = {
  id: string;
  location_query: string;
  search_terms: string[];
  status: string;
  apify_run_id: string | null;
  dataset_id: string | null;
  result_count: number;
  results: Place[];
  error_message: string | null;
  max_charge_usd: number;
  created_at: string;
  completed_at: string | null;
};

const RADIUS_TAG = "__wave_radius_km:";
const db = supabase as any;

export const Route = createFileRoute("/_authenticated/prospecting")({
  ssr: false,
  head: () => ({ meta: [{ title: "Prospecção — Wave" }, { name: "description", content: "Encontre e organize oportunidades comerciais por região." }] }),
  component: ProspectingPage,
});

function termOf(search: SavedSearch) {
  return (search.search_terms || []).find(term => !term.startsWith(RADIUS_TAG)) || "Pesquisa";
}
function radiusOf(search: SavedSearch) {
  const tag = (search.search_terms || []).find(term => term.startsWith(RADIUS_TAG));
  return tag ? Number(tag.slice(RADIUS_TAG.length)) : null;
}
function placeName(place: Place) {
  return String(place.title || place.name || "Estabelecimento sem nome");
}
function hasWebsite(place: Place) {
  return Boolean(String(place.website || "").trim());
}
function isWaveOpportunity(place: Place) {
  return !hasWebsite(place) && Boolean(place.phone);
}
function placeRating(place: Place) {
  const value = Number(place.totalScore ?? place.rating);
  return Number.isFinite(value) && value > 0 ? value : null;
}
function reviewCount(place: Place) {
  const value = Number(place.reviewsCount ?? place.reviewsCountText);
  return Number.isFinite(value) && value >= 0 ? value : null;
}
function businessCondition(place: Place) {
  if (place.permanentlyClosed) return "Fechado permanentemente";
  if (place.temporarilyClosed) return "Fechado temporariamente";
  if (place.permanentlyClosed === false || place.temporarilyClosed === false) return "Aberto / não indicado como fechado";
  return null;
}
function phoneDigits(phone: string) {
  return phone.replace(/\\D/g, "");
}

function ProspectingPage() {
  const [location, setLocation] = useState("Piraquara, Paraná, Brasil");
  const [niche, setNiche] = useState("restaurantes");
  const [radiusKm, setRadiusKm] = useState("5");
  const [searches, setSearches] = useState<SavedSearch[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [searching, setSearching] = useState(false);
  const [showRemoved, setShowRemoved] = useState(false);
  const [leadFilter, setLeadFilter] = useState("all");
  const [balance, setBalance] = useState<ApifyBalance | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(true);
  const [balanceError, setBalanceError] = useState("");

  const loadHistory = useCallback(async () => {
    const { data, error } = await db.from("wave_prospecting_searches").select("*").order("created_at", { ascending: false }).limit(50);
    if (error) {
      setLoadingHistory(false);
      toast.error("Não foi possível carregar o histórico salvo.");
      return [] as SavedSearch[];
    }
    const rows = ((data ?? []) as SavedSearch[]).filter(row => !(row.search_terms || []).includes("__wave_density_v1"));
    setSearches(rows);
    setLoadingHistory(false);
    return rows;
  }, []);

  const refreshBalance = useCallback(async () => {
    setBalanceLoading(true);
    setBalanceError("");
    const { data, error } = await supabase.functions.invoke("wave-apify-prospecting", {
      body: { action: "balance" },
    });
    if (error || !data?.ok || !data?.balance) {
      setBalanceError(data?.error || error?.message || "Saldo indisponível no momento.");
      setBalanceLoading(false);
      return;
    }
    setBalance(data.balance as ApifyBalance);
    setBalanceLoading(false);
  }, []);

  const updateSearch = async (id: string, patch: Partial<SavedSearch>) => {
    const { data, error } = await db.from("wave_prospecting_searches")
      .update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id).select().single();
    if (error) {
      toast.error("Não foi possível salvar essa alteração.");
      return null;
    }
    const updated = data as SavedSearch;
    setSearches(current => current.map(item => item.id === id ? updated : item));
    return updated;
  };

  const collectResults = async (search: SavedSearch, waitForCompletion: boolean) => {
    if (!search.apify_run_id) return;
    const attempts = waitForCompletion ? 24 : 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const statusResponse = await supabase.functions.invoke("wave-apify-prospecting", {
        body: { action: "status", runId: search.apify_run_id },
      });
      if (statusResponse.error || !statusResponse.data?.ok) {
        toast.error(statusResponse.data?.error || statusResponse.error?.message || "Falha ao verificar a pesquisa.");
        return;
      }
      const state = String(statusResponse.data.status || "").toUpperCase();
      const datasetId = statusResponse.data.datasetId || search.dataset_id;
      if (state === "SUCCEEDED") {
        if (!datasetId) {
          await updateSearch(search.id, { status: "failed", error_message: "A execução terminou sem conjunto de resultados." });
          return;
        }
        const resultResponse = await supabase.functions.invoke("wave-apify-prospecting", {
          body: { action: "results", datasetId },
        });
        if (resultResponse.error || !resultResponse.data?.ok) {
          await updateSearch(search.id, { status: "failed", error_message: resultResponse.data?.error || resultResponse.error?.message || "Não foi possível recuperar os estabelecimentos." });
          return;
        }
        const results = (Array.isArray(resultResponse.data.results) ? resultResponse.data.results : [])
          .map((place: Place) => ({ ...place, _wave_status: place._wave_status || "available", _wave_removed: false }));
        await updateSearch(search.id, {
          status: "succeeded",
          dataset_id: datasetId,
          results,
          result_count: results.length,
          completed_at: new Date().toISOString(),
          error_message: null,
        });
        toast.success(`${results.length} estabelecimentos salvos automaticamente.`);
        return;
      }
      if (["FAILED", "ABORTED", "TIMED-OUT"].includes(state)) {
        await updateSearch(search.id, { status: "failed", error_message: `A coleta terminou com status ${state}.` });
        toast.error("A pesquisa não foi concluída. O registro permaneceu no histórico.");
        return;
      }
      await updateSearch(search.id, { status: "running", dataset_id: datasetId || null });
      if (!waitForCompletion) return;
      await new Promise(resolve => window.setTimeout(resolve, 5000));
    }
    toast.info("A pesquisa ainda está em andamento. Ela ficou salva e pode ser retomada sem nova cobrança.");
  };

  useEffect(() => {
    let active = true;
    void loadHistory().then(rows => {
      if (!active) return;
      setLoadingHistory(false);
      rows.filter(row => row.status === "running" && row.apify_run_id)
        .forEach(row => { void collectResults(row, false).then(() => void loadHistory()); });
    });
    return () => { active = false; };
  }, [loadHistory]);

  useEffect(() => {
    void refreshBalance();
  }, [refreshBalance]);

  const startSearch = async (event: FormEvent) => {
    event.preventDefault();
    if (searching || !location.trim() || !niche.trim()) return;
    const radius = Number(radiusKm);
    if (!Number.isInteger(radius) || radius < 1 || radius > 25) {
      toast.error("Escolha um raio entre 1 e 25 km.");
      return;
    }
    const duplicate = searches.find(item =>
      item.status === "succeeded" &&
      item.location_query.trim().toLowerCase() === location.trim().toLowerCase() &&
      termOf(item).trim().toLowerCase() === niche.trim().toLowerCase() &&
      radiusOf(item) === radius
    );
    if (duplicate) {
      toast.info("Já existe uma pesquisa igual salva. Consulte o histórico para não gastar créditos novamente.");
      return;
    }

    setSearching(true);
    try {
      const { data: auth, error: authError } = await supabase.auth.getUser();
      if (authError || !auth.user) throw new Error("Sua sessão expirou. Entre novamente na Wave.");
      const { data: row, error: insertError } = await db.from("wave_prospecting_searches")
        .insert({
          user_id: auth.user.id,
          location_query: location.trim(),
          search_terms: [niche.trim(), RADIUS_TAG + radius],
          status: "queued",
          max_charge_usd: 0.50,
        }).select().single();
      if (insertError) throw insertError;

      const started = await supabase.functions.invoke("wave-apify-prospecting", {
        body: { action: "start", locationQuery: location.trim(), searchStringsArray: [niche.trim()], radiusKm: radius },
      });
      if (started.error || !started.data?.ok || !started.data.runId) {
        await updateSearch(row.id, { status: "failed", error_message: started.data?.error || started.error?.message || "Não foi possível iniciar a coleta." });
        throw new Error(started.data?.error || started.error?.message || "Não foi possível iniciar a pesquisa.");
      }
      const saved = await updateSearch(row.id, {
        status: "running",
        apify_run_id: started.data.runId,
        dataset_id: started.data.datasetId || null,
      });
      if (saved) await collectResults(saved, true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Erro inesperado ao pesquisar.");
    } finally {
      await loadHistory();
      await refreshBalance();
      setSearching(false);
    }
  };

  const changeLeadStatus = async (search: SavedSearch, index: number, status: LeadStatus) => {
    const results = [...(search.results || [])];
    results[index] = { ...results[index], _wave_status: status };
    await updateSearch(search.id, { results });
  };

  const removeLead = async (search: SavedSearch, index: number) => {
    const place = search.results[index];
    if (!window.confirm(`Remover "${placeName(place)}" da sua lista de prospecção? A pesquisa original continuará salva.`)) return;
    const results = [...(search.results || [])];
    results[index] = { ...results[index], _wave_removed: true };
    await updateSearch(search.id, { results });
    toast.success("Estabelecimento removido da lista ativa. A pesquisa original foi preservada.");
  };

  const restoreLead = async (search: SavedSearch, index: number) => {
    const results = [...(search.results || [])];
    results[index] = { ...results[index], _wave_removed: false };
    await updateSearch(search.id, { results });
  };

  const totalFound = searches.filter(s => s.status === "succeeded").reduce((sum, s) => sum + (s.results || []).filter(p => !p._wave_removed).length, 0);
  const availableCount = searches.reduce((sum, s) => sum + (s.results || []).filter(p => !p._wave_removed && (p._wave_status || "available") === "available").length, 0);
  const contactedCount = searches.reduce((sum, s) => sum + (s.results || []).filter(p => !p._wave_removed && p._wave_status === "contacted").length, 0);
  const noWebsiteCount = searches.reduce((sum, s) => sum + (s.results || []).filter(p => !p._wave_removed && !hasWebsite(p)).length, 0);

  return (
    <main className="min-h-[calc(100vh-3.5rem)] bg-[#f6f9fd] px-4 py-7 text-slate-800 sm:px-7 sm:py-10">
      <div className="mx-auto max-w-[1450px]">
        <div className="mb-7">
          <p className="text-xs font-bold uppercase tracking-[.2em] text-[#2998c9]">Inteligência comercial · Wave</p>
          <h1 className="mt-2 text-3xl font-bold sm:text-4xl">Prospecção</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">Pesquise empresas por nicho e distância, organize os contatos e acompanhe quem ainda está disponível e quem você já abordou.</p>
        </div>

        <section className="mb-6 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-[.16em] text-slate-500">Conta Apify · saldo real</p>
              <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 className="text-3xl font-bold tabular-nums text-slate-900">
                  {balanceLoading ? "Consultando..." : balance?.remainingUsd !== null && balance?.remainingUsd !== undefined ? balance.remainingUsd.toLocaleString("en-US", { style: "currency", currency: "USD" }) : "—"}
                </h2>
                <span className="text-sm text-slate-500">disponível no ciclo atual</span>
              </div>
              {balanceError && <p className="mt-2 text-sm text-rose-700">{balanceError}</p>}
              {balance && <p className="mt-2 text-xs text-slate-500">
                Utilizado: {balance.usedUsd !== null ? balance.usedUsd.toLocaleString("en-US", { style: "currency", currency: "USD" }) : "—"}
                {" · "}Limite: {balance.limitUsd !== null ? balance.limitUsd.toLocaleString("en-US", { style: "currency", currency: "USD" }) : "não informado"}
              </p>}
              {balance?.monthlyUsageCycle?.endAt && <p className="mt-1 text-xs text-slate-500">Ciclo encerra em {new Date(balance.monthlyUsageCycle.endAt).toLocaleDateString("pt-BR")}</p>}
              {balance?.updatedAt && <p className="mt-1 text-[11px] text-slate-400">Atualizado em {new Date(balance.updatedAt).toLocaleString("pt-BR")}</p>}
            </div>
            <button onClick={() => void refreshBalance()} disabled={balanceLoading} className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              <RefreshCw className={"size-4 " + (balanceLoading ? "animate-spin" : "")} /> Atualizar saldo
            </button>
          </div>
          <p className="mt-3 text-xs leading-5 text-slate-500">Consulta direta à API oficial da Apify. Este valor representa o limite de consumo restante do ciclo, não dinheiro sacável. O teto de US$ 0,50 por pesquisa é um limite separado.</p>
        </section>

        <section className="mb-6 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm sm:p-6">
          <div className="mb-4 flex items-center gap-3">
            <div className="rounded-xl bg-cyan-50 p-3 text-[#2998c9]"><Search className="size-5" /></div>
            <div><h2 className="text-xl font-bold">Nova pesquisa</h2><p className="text-sm text-slate-500">Preencha os três campos. A Wave busca e salva os estabelecimentos automaticamente.</p></div>
          </div>
          <form onSubmit={startSearch} className="grid gap-3 lg:grid-cols-[1.2fr_1fr_170px_auto]">
            <label className="text-sm font-semibold">Cidade / ponto de referência
              <input value={location} onChange={e => setLocation(e.target.value)} placeholder="Ex.: Piraquara, PR" className="mt-1 h-11 w-full rounded-lg border border-slate-200 bg-white px-3 font-normal outline-none focus:border-sky-400" required />
            </label>
            <label className="text-sm font-semibold">Nicho / tipo de estabelecimento
              <input value={niche} onChange={e => setNiche(e.target.value)} placeholder="Ex.: restaurantes, clínicas, oficinas" className="mt-1 h-11 w-full rounded-lg border border-slate-200 bg-white px-3 font-normal outline-none focus:border-sky-400" required />
            </label>
            <label className="text-sm font-semibold">Raio de busca
              <select value={radiusKm} onChange={e => setRadiusKm(e.target.value)} className="mt-1 h-11 w-full rounded-lg border border-slate-200 bg-white px-3 font-normal">
                {[1, 2, 5, 10, 15, 25].map(km => <option key={km} value={km}>{km} km</option>)}
              </select>
            </label>
            <button disabled={searching} className="mt-auto inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#20cbb6] via-[#2998d8] to-[#6554e8] px-5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60">
              {searching ? <><Loader2 className="size-4 animate-spin" /> Buscando...</> : <><Search className="size-4" /> Buscar estabelecimentos</>}
            </button>
          </form>
          <div className="mt-3 flex flex-wrap items-start justify-between gap-2 text-xs text-slate-500">
            <span>Área circular calculada a partir do ponto informado, com raio real aplicado à busca.</span>
            <span className="font-semibold text-amber-800">Até 25 resultados por pesquisa · teto de cobrança Apify: US$ 0,50 por execução.</span>
          </div>
        </section>

        <div className="mb-6 grid gap-3 sm:grid-cols-3">
          <Summary icon={<Building2 className="size-5" />} label="Na lista ativa" value={totalFound} />
          <Summary icon={<Clock3 className="size-5" />} label="Disponíveis · não contatados" value={availableCount} />
          <Summary icon={<CheckCircle2 className="size-5" />} label="Já contatados" value={contactedCount} />
        </div>

        <section>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="text-xl font-bold">Histórico e lista de estabelecimentos</h2><p className="text-sm text-slate-500">As pesquisas e as marcações ficam salvas na sua conta.</p></div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-xs font-medium text-slate-600">Filtrar: <select value={leadFilter} onChange={e => setLeadFilter(e.target.value)} className="ml-1 h-9 rounded-lg border border-slate-200 bg-white px-2"><option value="all">Todos</option><option value="no_site">Sem site informado</option><option value="with_site">Com site</option><option value="with_phone">Com telefone</option><option value="opportunity">Possíveis oportunidades Wave</option></select></label>
              <label className="flex items-center gap-2 text-xs font-medium text-slate-600"><input type="checkbox" checked={showRemoved} onChange={e => setShowRemoved(e.target.checked)} /> Mostrar removidos</label>
              <button onClick={() => void loadHistory()} className="inline-flex items-center gap-1 text-xs font-semibold text-[#1685b8] hover:underline"><RefreshCw className="size-3" /> Atualizar</button>
            </div>
          </div>

          {loadingHistory ? <div className="rounded-xl border bg-white p-8 text-center text-sm text-slate-500">Carregando histórico...</div> :
            searches.length === 0 ? <div className="rounded-2xl border border-dashed bg-white p-10 text-center"><Search className="mx-auto size-9 text-slate-300" /><h3 className="mt-3 font-semibold">Nenhuma pesquisa ainda</h3><p className="mt-1 text-sm text-slate-500">Faça sua primeira busca para montar sua lista de oportunidades.</p></div> :
            <div className="space-y-4">{searches.map(search => {
              const places = (search.results || []).map((place, index) => ({ place, index })).filter(({ place }) => (showRemoved || !place._wave_removed) && (
                leadFilter === "all" ||
                (leadFilter === "no_site" && !hasWebsite(place)) ||
                (leadFilter === "with_site" && hasWebsite(place)) ||
                (leadFilter === "with_phone" && Boolean(place.phone)) ||
                (leadFilter === "opportunity" && isWaveOpportunity(place))
              ));
              return <article key={search.id} className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-slate-50/80 px-5 py-4">
                  <div><h3 className="font-bold">{termOf(search)} <span className="font-normal text-slate-500">· {search.location_query}</span></h3><p className="mt-1 text-xs text-slate-500">{new Date(search.created_at).toLocaleString("pt-BR")} · Raio: {radiusOf(search) ? radiusOf(search) + " km" : "não registrado"} · {search.result_count} resultado(s)</p></div>
                  <div className="flex items-center gap-2">
                    <span className={"rounded-full px-3 py-1 text-xs font-semibold " + (search.status === "succeeded" ? "bg-emerald-50 text-emerald-700" : search.status === "failed" ? "bg-rose-50 text-rose-700" : "bg-amber-50 text-amber-800")}>{search.status === "succeeded" ? "Concluída" : search.status === "failed" ? "Falhou" : "Em andamento"}</span>
                    {search.status === "running" && <button onClick={() => void collectResults(search, false)} className="inline-flex items-center gap-1 rounded-lg border bg-white px-3 py-2 text-xs font-semibold hover:bg-slate-100"><RotateCcw className="size-3" /> Retomar</button>}
                  </div>
                </div>
                {search.error_message && <p className="px-5 pt-3 text-sm text-rose-700">{search.error_message}</p>}
                {search.status === "succeeded" && places.length === 0 && <p className="p-5 text-sm text-slate-500">Nenhum estabelecimento nesta visualização. Ative “Mostrar removidos” para conferir os arquivados.</p>}
                {search.status === "succeeded" && <div className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-3">{places.map(({ place, index }) => {
                  const status = place._wave_status || "available";
                  const digits = place.phone ? phoneDigits(String(place.phone)) : "";
                  return <div key={String(place.placeId || place.url || place.title || index)} className={"rounded-xl border p-4 " + (place._wave_removed ? "border-dashed border-slate-300 bg-slate-50 opacity-70" : "border-slate-200 bg-white")}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0"><h4 className="font-bold leading-snug">{placeName(place)}</h4><p className="mt-1 text-xs text-slate-500">{place.categoryName || termOf(search)}</p></div>
                      {place._wave_removed ? <span className="rounded-full bg-slate-200 px-2 py-1 text-[10px] font-semibold text-slate-600">Removido</span> : <span className={"rounded-full px-2 py-1 text-[10px] font-semibold " + (status === "contacted" ? "bg-emerald-50 text-emerald-700" : status === "not_fit" ? "bg-slate-100 text-slate-600" : "bg-sky-50 text-sky-700")}>{status === "contacted" ? "Já contatado" : status === "not_fit" ? "Não é oportunidade" : "Disponível"}</span>}
                    </div>
                    {place.address && <p className="mt-3 flex items-start gap-2 text-xs text-slate-600"><MapPin className="mt-0.5 size-3.5 shrink-0" />{place.address}</p>}
                    {place.phone && <p className="mt-2 flex items-center gap-2 text-xs text-slate-700"><Phone className="size-3.5 shrink-0" />{place.phone}</p>}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <span className={"rounded-full px-2 py-1 text-[10px] font-semibold " + (hasWebsite(place) ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800")}>{hasWebsite(place) ? "Tem site" : "Sem site informado"}</span>
                      {placeRating(place) !== null && <span className="rounded-full bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-800">★ {placeRating(place)?.toFixed(1)}{reviewCount(place) !== null ? " · " + reviewCount(place) + " avaliações" : ""}</span>}
                      {businessCondition(place) && <span className="rounded-full bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-600">{businessCondition(place)}</span>}
                      {isWaveOpportunity(place) && <span className="rounded-full bg-sky-50 px-2 py-1 text-[10px] font-semibold text-sky-700">Possível oportunidade Wave</span>}
                    </div>
                    {!hasWebsite(place) && <p className="mt-2 text-[11px] leading-4 text-slate-500">A busca não retornou um site para este perfil. Isso não confirma que o estabelecimento não tenha site.</p>}
                    <div className="mt-3 flex flex-wrap gap-3 text-xs font-semibold">
                      {place.phone && <a href={"tel:" + place.phone} className="text-sky-700 hover:underline">Ligar</a>}
                      {digits.length >= 10 && <a href={"https://wa.me/" + (digits.startsWith("55") ? digits : "55" + digits)} target="_blank" rel="noreferrer" className="text-emerald-700 hover:underline">WhatsApp</a>}
                      {place.website && <a href={String(place.website).startsWith("http") ? place.website : "https://" + place.website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sky-700 hover:underline"><Globe className="size-3" /> Site</a>}
                      {place.url && <a href={place.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sky-700 hover:underline">Maps <ExternalLink className="size-3" /></a>}
                    </div>
                    <div className="mt-4 border-t pt-3">
                      {!place._wave_removed ? <div className="flex items-center gap-2">
                        <select aria-label={"Status de " + placeName(place)} value={status} onChange={e => void changeLeadStatus(search, index, e.target.value as LeadStatus)} className="h-9 min-w-0 flex-1 rounded-lg border bg-white px-2 text-xs font-semibold">
                          <option value="available">Disponível · não contatado</option>
                          <option value="contacted">Já contatado / utilizado</option>
                          <option value="not_fit">Não é oportunidade</option>
                        </select>
                        <button title="Remover da lista ativa" onClick={() => void removeLead(search, index)} className="inline-flex size-9 items-center justify-center rounded-lg border text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"><Trash2 className="size-4" /></button>
                      </div> : <button onClick={() => void restoreLead(search, index)} className="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:underline"><RotateCcw className="size-3" /> Restaurar na lista</button>}
                    </div>
                  </div>;
                })}</div>}
                {search.status !== "succeeded" && search.status !== "failed" && <div className="flex items-center gap-2 p-5 text-sm text-slate-500"><Loader2 className="size-4 animate-spin" /> A coleta está sendo processada. Você pode sair e voltar; a Wave tentará recuperar os resultados salvos.</div>}
              </article>;
            })}</div>}
        </section>
      </div>
    </main>
  );
}

function Summary({ icon, label, value }: { icon: ReactNode; label: string; value: number }) {
  return <div className="flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-4"><div className="rounded-xl bg-sky-50 p-3 text-sky-700">{icon}</div><div><p className="text-xs text-slate-500">{label}</p><p className="mt-1 text-2xl font-bold tabular-nums">{value}</p></div></div>;
}

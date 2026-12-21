import {
  getGroups,
  getContentQueue,
  findMessageTemplateByName,
  getSchedulerConfiguration,
  isUserActive,
  setSchedulerInterval,
  setSchedulerModelName,
  setSchedulerStoppedAt,
  setSchedulerStatus
} from '../database/memory.db';
import { SchedulerStatus } from '../types';
import { currentTenantId, runWithTenant } from './TenantContext';
import { MessageService } from './MessageService';

interface SchedulerState {
  timer: NodeJS.Timeout | null;
  iniciando: boolean;
  verificationTimer: NodeJS.Timeout | null;
  modeloAtual: string | null;
  indiceFila: number;
  intervaloAtual: number | null;
  ultimoParadaEm: number | null;
}

const estados = new Map<string, SchedulerState>();
const TEMPO_ESPERA_REINICIO_MS = 5 * 60 * 1000;

function obterEstado(tenantId = currentTenantId()): SchedulerState {
  let state = estados.get(tenantId);
  if (!state) {
    state = {
      timer: null,
      iniciando: false,
      verificationTimer: null,
      modeloAtual: null,
      indiceFila: 0,
      intervaloAtual: null,
      ultimoParadaEm: getSchedulerConfiguration().stoppedAt
    };
    estados.set(tenantId, state);
  }
  return state;
}

export class SchedulerService {
  public static readonly MAX_INTERVAL_MINUTES = Math.floor(2_147_483_647 / 60_000);
  public static readonly CONTENT_QUEUE_MODEL_NAME = '__FILA_CONTEUDO__';

  public static async iniciar(
    intervaloMinutos: number,
    nomeModelo: string,
    enviarImediatamente = true
  ): Promise<boolean> {
    const tenantId = currentTenantId();
    const state = obterEstado(tenantId);
    if (
      !Number.isSafeInteger(intervaloMinutos) ||
      intervaloMinutos <= 0 ||
      intervaloMinutos > this.MAX_INTERVAL_MINUTES ||
      state.timer !== null ||
      state.iniciando
    ) {
      return false;
    }

    if (tenantId !== 'admin' && !isUserActive(tenantId)) return false;
    if (state.ultimoParadaEm !== null) {
      if (Date.now() - state.ultimoParadaEm < TEMPO_ESPERA_REINICIO_MS) return false;
      state.ultimoParadaEm = null;
      setSchedulerStoppedAt(null);
    }

    const usandoFila = nomeModelo === this.CONTENT_QUEUE_MODEL_NAME;
    const modelo = usandoFila ? undefined : findMessageTemplateByName(nomeModelo);
    const conteudos = usandoFila ? getContentQueue() : [];
    const gruposAtivos = getGroups().filter(grupo => grupo.active);
    if ((!usandoFila && !modelo) || (usandoFila && conteudos.length === 0) || gruposAtivos.length === 0) {
      return false;
    }

    state.modeloAtual = nomeModelo;
    state.indiceFila = 0;
    state.intervaloAtual = intervaloMinutos;
    state.iniciando = true;
    try {
      if (enviarImediatamente) {
        await this.enviarConteudoAtual(state, gruposAtivos);
      }
    } finally {
      state.iniciando = false;
    }
    setSchedulerInterval(intervaloMinutos);
    setSchedulerStatus(SchedulerStatus.RUNNING);
    setSchedulerModelName(nomeModelo);
    this.agendarProximaRodada(tenantId, state);

    state.verificationTimer = setInterval(() => {
      void runWithTenant(tenantId, () => MessageService.verificarEApagar());
    }, 60 * 1000);
    return true;
  }

  public static parar(registrarEspera = true): void {
    const state = obterEstado();
    const estavaRodando = state.timer !== null;
    if (state.timer !== null) clearInterval(state.timer);
    if (state.verificationTimer !== null) clearInterval(state.verificationTimer);
    state.timer = null;
    state.iniciando = false;
    state.verificationTimer = null;
    state.modeloAtual = null;
    state.indiceFila = 0;
    state.intervaloAtual = null;
    setSchedulerStatus(SchedulerStatus.STOPPED);
    setSchedulerModelName(null);
    if (registrarEspera && estavaRodando) {
      state.ultimoParadaEm = Date.now();
      setSchedulerStoppedAt(state.ultimoParadaEm);
    } else if (!registrarEspera) {
      state.ultimoParadaEm = null;
      setSchedulerStoppedAt(null);
    }
  }

  public static tempoAguardandoReinicio(): number {
    const state = obterEstado();
    if (state.ultimoParadaEm === null) return 0;
    const restante = TEMPO_ESPERA_REINICIO_MS - (Date.now() - state.ultimoParadaEm);
    if (restante <= 0) {
      state.ultimoParadaEm = null;
      setSchedulerStoppedAt(null);
      return 0;
    }
    return Math.ceil(restante / 1000);
  }

  public static alterarIntervalo(intervaloMinutos: number): boolean {
    const tenantId = currentTenantId();
    const state = obterEstado(tenantId);
    if (
      !Number.isSafeInteger(intervaloMinutos) ||
      intervaloMinutos <= 0 ||
      intervaloMinutos > this.MAX_INTERVAL_MINUTES ||
      state.timer === null
    ) {
      return false;
    }

    clearInterval(state.timer);
    state.intervaloAtual = intervaloMinutos;
    setSchedulerInterval(intervaloMinutos);
    this.agendarProximaRodada(tenantId, state);
    return true;
  }

  private static agendarProximaRodada(tenantId: string, state: SchedulerState): void {
    if (state.timer !== null) clearInterval(state.timer);
    const intervalo = state.intervaloAtual;
    if (intervalo === null) return;

    state.timer = setInterval(() => {
      void runWithTenant(tenantId, async () => {
        if (tenantId !== 'admin' && !isUserActive(tenantId)) {
          this.parar(false);
          setSchedulerStatus(SchedulerStatus.STOPPED);
          return;
        }
        await this.enviarConteudoAtual(state, getGroups().filter(grupo => grupo.active));
      }).catch(erro => {
        console.error(`❌ Erro na rodada de divulgação do tenant ${tenantId}:`, erro);
      });
    }, intervalo * 60 * 1000);
  }

  private static async enviarConteudoAtual(state: SchedulerState, grupos: ReturnType<typeof getGroups>): Promise<void> {
    if (grupos.length === 0) return;

    if (state.modeloAtual === this.CONTENT_QUEUE_MODEL_NAME) {
      const conteudos = getContentQueue();
      if (conteudos.length === 0) {
        console.warn('⚠️ Fila de conteúdo vazia; divulgação pausada.');
        this.parar(false);
        return;
      }

      const indice = state.indiceFila % conteudos.length;
      const item = conteudos[indice];
      if (!item) return;
      state.indiceFila = (indice + 1) % conteudos.length;
      await MessageService.enviarParaGrupos(grupos, item);
      return;
    }

    const modelo = state.modeloAtual
      ? findMessageTemplateByName(state.modeloAtual)
      : undefined;
    if (modelo) await MessageService.enviarParaGrupos(grupos, modelo.content);
  }

  public static estaRodando(): boolean {
    return obterEstado().timer !== null;
  }

  public static async restaurar(): Promise<void> {
    const config = getSchedulerConfiguration();
    if (config.status !== SchedulerStatus.RUNNING || !config.modelName) return;
    if (currentTenantId() !== 'admin' && !isUserActive(currentTenantId())) {
      setSchedulerStatus(SchedulerStatus.STOPPED);
      setSchedulerModelName(null);
      return;
    }
    const restored = await this.iniciar(config.intervalMinutes, config.modelName, false);
    if (!restored) {
      setSchedulerStatus(SchedulerStatus.STOPPED);
      setSchedulerModelName(null);
    }
  }
}

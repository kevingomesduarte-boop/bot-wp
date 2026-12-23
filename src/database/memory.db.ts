// ==============================================
// Clientes são persistidos em data/users.json.
// Cada cliente tem grupos, modelos e estado do disparo persistidos em arquivo separado.
// ==============================================


import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import type { Group } from '../models/Group';
import type { ContentItem } from '../models/ContentItem';
import type { MessageTemplate } from '../models/MessageTemplate';
import { DEFAULT_CLIENT_PERMISSIONS, type User } from '../models/User';
import { SchedulerStatus } from '../types';
import { currentTenantId } from '../services/TenantContext';

// ==============================================
// 🧑‍💼 USUÁRIOS
// ==============================================
const usersPath = resolve(process.cwd(), 'data', 'users.json');

type PersistedUser = Omit<User, 'createdAt' | 'expirationDate'> & {
  createdAt: string;
  expirationDate?: string;
};

function isPersistedUser(value: unknown): value is PersistedUser {
  if (typeof value !== 'object' || value === null) return false;
  if (!('id' in value) || !('number' in value) || !('role' in value)) return false;
  if (!('permissions' in value) || !('createdAt' in value)) return false;

  return typeof value.id === 'string' &&
    typeof value.number === 'string' &&
    (value.role === 'ADMIN' || value.role === 'CLIENT') &&
    Array.isArray(value.permissions) &&
    value.permissions.every(permission => typeof permission === 'string') &&
    typeof value.createdAt === 'string' &&
    (!('expirationDate' in value) || value.expirationDate === undefined || typeof value.expirationDate === 'string') &&
    (!('activationKeyHash' in value) || value.activationKeyHash === undefined || typeof value.activationKeyHash === 'string') &&
    (!('activated' in value) || value.activated === undefined || typeof value.activated === 'boolean') &&
    (!('sessionName' in value) || value.sessionName === undefined || typeof value.sessionName === 'string');
}

function salvarUsuarios(lista: User[]): void {
  mkdirSync(dirname(usersPath), { recursive: true });
  writeFileSync(usersPath, JSON.stringify(lista, null, 2), 'utf8');
}

function carregarUsuarios(): User[] {
  let conteudo: string;
  try {
    conteudo = readFileSync(usersPath, 'utf8');
  } catch (erro) {
    if (
      typeof erro === 'object' &&
      erro !== null &&
      'code' in erro &&
      erro.code === 'ENOENT'
    ) {
      return [];
    }
    throw erro;
  }

  let dados: unknown;
  try {
    dados = JSON.parse(conteudo);
  } catch (erro) {
    throw new Error(`Cadastro de usuários inválido em ${usersPath}.`, { cause: erro });
  }

  if (!Array.isArray(dados) || !dados.every(isPersistedUser)) {
    throw new Error(`Cadastro de usuários inválido em ${usersPath}.`);
  }

  let atualizouPermissoes = false;
  const lista = dados.map((usuario): User => {
    const criadoEm = new Date(usuario.createdAt);
    const expiraEm = usuario.expirationDate ? new Date(usuario.expirationDate) : undefined;
    if (Number.isNaN(criadoEm.getTime()) || (expiraEm && Number.isNaN(expiraEm.getTime()))) {
      throw new Error(`Data inválida no cadastro do usuário ${usuario.number}.`);
    }

    let permissoes = usuario.permissions
      .filter(permissao =>
        permissao !== 'cadastrargrupo' &&
        permissao !== 'excluirgrupo' &&
        permissao !== 'editargrupo' &&
        permissao !== 'offgrupo' &&
        permissao !== 'intervalo' &&
        permissao !== 'tempoapagar' &&
        permissao !== 'listarmensagens' &&
        permissao !== 'criarmensagem' &&
        permissao !== 'editarmensagem' &&
        permissao !== 'excluirmensagem'
      );
    if (usuario.permissions.includes('cadastrargrupo') && !permissoes.includes('buscagrupo')) {
      permissoes = [...permissoes, 'buscagrupo'];
    }
    if (usuario.permissions.includes('intervalo') && !permissoes.includes('tempo')) {
      permissoes = [...permissoes, 'tempo'];
    }
    if (usuario.permissions.includes('tempoapagar') && !permissoes.includes('apagarmensagem')) {
      permissoes = [...permissoes, 'apagarmensagem'];
    }
    if (
      usuario.permissions.length !== permissoes.length ||
      usuario.permissions.some((permissao, indice) => permissao !== permissoes[indice])
    ) {
      atualizouPermissoes = true;
    }
    if (usuario.role === 'CLIENT') {
      for (const permissao of DEFAULT_CLIENT_PERMISSIONS) {
        if (!permissoes.includes(permissao)) {
          permissoes.push(permissao);
          atualizouPermissoes = true;
        }
      }
    }

    return {
      ...usuario,
      permissions: permissoes,
      createdAt: criadoEm,
      expirationDate: expiraEm
    };
  });

  if (atualizouPermissoes) salvarUsuarios(lista);
  return lista;
}

export let users: User[] = carregarUsuarios();

function normalizarNumero(numero: string): string {
  return numero.replace(/\D/g, '');
}

// Função para cadastrar um usuário
export function createUser(user: User): void {
  const novosUsuarios = [...users, { ...user, number: normalizarNumero(user.number) }];
  salvarUsuarios(novosUsuarios);
  users = novosUsuarios;
}

// Função para buscar um usuário pelo número
export function findUserByNumber(number: string): User | undefined {
  const numeroNormalizado = normalizarNumero(number);
  if (!numeroNormalizado) return undefined;
  return users.find(u => normalizarNumero(u.number) === numeroNormalizado);
}

// Função para editar um usuário
export function updateUser(number: string, dados: Partial<User>): boolean {
  const usuario = findUserByNumber(number);
  if (!usuario) return false;

  const usuariosAtualizados = users.map(item =>
    item === usuario ? { ...item, ...dados } : item
  );
  salvarUsuarios(usuariosAtualizados);
  users = usuariosAtualizados;
  return true;
}

// Função para excluir um usuário
export function deleteUser(number: string): boolean {
  const numeroNormalizado = normalizarNumero(number);
  if (!numeroNormalizado) return false;
  const tamanhoAntes = users.length;
  const usuariosAtualizados = users.filter(u => normalizarNumero(u.number) !== numeroNormalizado);
  if (usuariosAtualizados.length === tamanhoAntes) return false;
  salvarUsuarios(usuariosAtualizados);
  users = usuariosAtualizados;
  return true;
}

// ==============================================
// 👥 GRUPOS
// ==============================================
interface TenantData {
  groups: Group[];
  messageTemplates: MessageTemplate[];
  contentQueue: ContentItem[];
  schedulerStatus: SchedulerStatus;
  schedulerIntervalMinutes: number;
  schedulerDeleteMinutes: number;
  schedulerModelName: string | null;
  schedulerStoppedAt: number | null;
}

interface PersistedTenantData {
  groups: Array<Omit<Group, 'createdAt'> & { createdAt: string }>;
  messageTemplates: Array<Omit<MessageTemplate, 'createdAt'> & { createdAt: string }>;
  contentQueue?: Array<
    | { id: string; type: 'text'; content: string; createdAt: string }
    | { id: string; type: 'image'; content: string; mediaFile: string; createdAt: string }
  >;
  schedulerStatus: SchedulerStatus;
  schedulerIntervalMinutes: number;
  schedulerDeleteMinutes: number;
  schedulerModelName?: string | null;
  schedulerStoppedAt?: number | null;
}

const tenantData = new Map<string, TenantData>();

function isPersistedContentItem(value: unknown): value is NonNullable<PersistedTenantData['contentQueue']>[number] {
  if (typeof value !== 'object' || value === null) return false;
  if (!('id' in value) || !('type' in value) || !('content' in value) || !('createdAt' in value)) return false;
  if (
    typeof value.id !== 'string' ||
    typeof value.content !== 'string' ||
    typeof value.createdAt !== 'string'
  ) return false;
  if (value.type === 'text') return true;
  return value.type === 'image' && 'mediaFile' in value && typeof value.mediaFile === 'string';
}

function getTenantData(tenantId = currentTenantId()): TenantData {
  const cached = tenantData.get(tenantId);
  if (cached) return cached;

  const path = resolve(process.cwd(), 'data', 'tenants', `${normalizarNumero(tenantId) || 'admin'}.json`);
  let conteudo: string;
  try {
    conteudo = readFileSync(path, 'utf8');
  } catch (erro) {
    if (
      typeof erro === 'object' &&
      erro !== null &&
      'code' in erro &&
      erro.code === 'ENOENT'
    ) {
      const vazio: TenantData = {
        groups: [],
        messageTemplates: [],
        contentQueue: [],
        schedulerStatus: SchedulerStatus.STOPPED,
        schedulerIntervalMinutes: 30,
        schedulerDeleteMinutes: 60,
        schedulerModelName: null,
        schedulerStoppedAt: null
      };
      tenantData.set(tenantId, vazio);
      return vazio;
    }
    throw erro;
  }

  let dados: unknown;
  try {
    dados = JSON.parse(conteudo);
  } catch (erro) {
    throw new Error(`Dados do cliente inválidos em ${path}.`, { cause: erro });
  }

  if (typeof dados !== 'object' || dados === null || !('groups' in dados) || !('messageTemplates' in dados)) {
    throw new Error(`Dados do cliente inválidos em ${path}.`);
  }

  const registro = dados as Partial<PersistedTenantData>;
  if (!Array.isArray(registro.groups) || !Array.isArray(registro.messageTemplates)) {
    throw new Error(`Dados do cliente inválidos em ${path}.`);
  }
  if (
    registro.contentQueue !== undefined &&
    (!Array.isArray(registro.contentQueue) || !registro.contentQueue.every(isPersistedContentItem))
  ) {
    throw new Error(`Fila de conteúdo inválida em ${path}.`);
  }
  if (
    registro.schedulerStoppedAt !== undefined &&
    registro.schedulerStoppedAt !== null &&
    (!Number.isSafeInteger(registro.schedulerStoppedAt) || registro.schedulerStoppedAt < 0)
  ) {
    throw new Error(`Estado do agendamento inválido em ${path}.`);
  }

  const contentQueue = (registro.contentQueue ?? []).map(item => {
    const createdAt = new Date(item.createdAt);
    if (Number.isNaN(createdAt.getTime())) {
      throw new Error(`Data inválida na fila de conteúdo em ${path}.`);
    }
    return item.type === 'image'
      ? { id: item.id, type: item.type, content: item.content, mediaFile: item.mediaFile, createdAt }
      : { id: item.id, type: item.type, content: item.content, createdAt };
  });

  const convertido: TenantData = {
    groups: registro.groups.map(group => ({ ...group, createdAt: new Date(group.createdAt) })),
    messageTemplates: registro.messageTemplates.map(template => ({
      ...template,
      createdAt: new Date(template.createdAt)
    })),
    contentQueue,
    schedulerStatus: registro.schedulerStatus ?? SchedulerStatus.STOPPED,
    schedulerIntervalMinutes: registro.schedulerIntervalMinutes ?? 30,
    schedulerDeleteMinutes: registro.schedulerDeleteMinutes ?? 60,
    schedulerModelName: registro.schedulerModelName ?? null,
    schedulerStoppedAt: registro.schedulerStoppedAt ?? null
  };
  tenantData.set(tenantId, convertido);
  return convertido;
}

function salvarTenantData(data: TenantData, tenantId = currentTenantId()): void {
  const path = resolve(process.cwd(), 'data', 'tenants', `${normalizarNumero(tenantId) || 'admin'}.json`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2), 'utf8');
}

export function getGroups(): Group[] {
  return getTenantData().groups;
}

export function getMessageTemplates(): MessageTemplate[] {
  return getTenantData().messageTemplates;
}

export function getContentQueue(): ContentItem[] {
  return getTenantData().contentQueue;
}

export function createContentQueueItem(item: ContentItem): void {
  const data = getTenantData();
  data.contentQueue.push(item);
  salvarTenantData(data);
}

export function updateContentQueueImageCaption(id: string, caption: string): boolean {
  const data = getTenantData();
  const item = data.contentQueue.find(content => content.id === id);
  if (!item || item.type !== 'image') return false;
  const previousCaption = item.content;
  item.content = caption;
  try {
    salvarTenantData(data);
  } catch (erro) {
    item.content = previousCaption;
    throw erro;
  }
  return true;
}

export function deleteContentQueueItem(id: string): ContentItem | undefined {
  const data = getTenantData();
  const index = data.contentQueue.findIndex(item => item.id === id);
  if (index < 0) return undefined;
  const [item] = data.contentQueue.splice(index, 1);
  salvarTenantData(data);
  return item;
}

// Cadastrar grupo
export function createGroup(group: Group): void {
  const data = getTenantData();
  data.groups.push(group);
  salvarTenantData(data);
}

// Buscar grupo pelo número
export function findGroupByNumber(number: string): Group | undefined {
  return getGroups().find(g => g.number === number);
}

// Editar grupo
export function updateGroup(number: string, dados: Partial<Group>): boolean {
  const grupo = findGroupByNumber(number);
  if (!grupo) return false;
  
  Object.assign(grupo, dados);
  salvarTenantData(getTenantData());
  return true;
}

// Excluir grupo
export function deleteGroup(number: string): boolean {
  const data = getTenantData();
  const tamanhoAntes = data.groups.length;
  data.groups = data.groups.filter(g => g.number !== number);
  if (data.groups.length < tamanhoAntes) salvarTenantData(data);
  return data.groups.length < tamanhoAntes;
}

// ==============================================
// 💬 MODELOS DE MENSAGEM
// ==============================================
// Criar modelo de mensagem
export function createMessageTemplate(template: MessageTemplate): void {
  const data = getTenantData();
  data.messageTemplates.push(template);
  salvarTenantData(data);
}

// Buscar modelo pelo nome
export function findMessageTemplateByName(name: string): MessageTemplate | undefined {
  return getMessageTemplates().find(m => m.name === name);
}

// Editar modelo de mensagem
export function updateMessageTemplate(name: string, dados: Partial<MessageTemplate>): boolean {
  const modelo = findMessageTemplateByName(name);
  if (!modelo) return false;
  
  Object.assign(modelo, dados);
  salvarTenantData(getTenantData());
  return true;
}

// Excluir modelo de mensagem
export function deleteMessageTemplate(name: string): boolean {
  const data = getTenantData();
  const tamanhoAntes = data.messageTemplates.length;
  data.messageTemplates = data.messageTemplates.filter(m => m.name !== name);
  if (data.messageTemplates.length < tamanhoAntes) salvarTenantData(data);
  return data.messageTemplates.length < tamanhoAntes;
}

// ==============================================
// ⏰ ESTADO DO DISPARO AUTOMÁTICO
// ==============================================
export function setSchedulerStatus(status: SchedulerStatus): void {
  const data = getTenantData();
  data.schedulerStatus = status;
  salvarTenantData(data);
}

export function setSchedulerInterval(minutos: number): void {
  const data = getTenantData();
  data.schedulerIntervalMinutes = minutos;
  salvarTenantData(data);
}

export function setSchedulerDeleteTime(minutos: number): void {
  const data = getTenantData();
  data.schedulerDeleteMinutes = minutos;
  salvarTenantData(data);
}

export function getSchedulerDeleteTime(): number {
  return getTenantData().schedulerDeleteMinutes;
}

export function getSchedulerConfiguration(): {
  status: SchedulerStatus;
  intervalMinutes: number;
  modelName: string | null;
  stoppedAt: number | null;
} {
  const data = getTenantData();
  return {
    status: data.schedulerStatus,
    intervalMinutes: data.schedulerIntervalMinutes,
    modelName: data.schedulerModelName,
    stoppedAt: data.schedulerStoppedAt
  };
}

export function setSchedulerModelName(name: string | null): void {
  const data = getTenantData();
  data.schedulerModelName = name;
  salvarTenantData(data);
}

export function setSchedulerStoppedAt(timestamp: number | null): void {
  const data = getTenantData();
  data.schedulerStoppedAt = timestamp;
  salvarTenantData(data);
}

export function activateUser(number: string, keyHash: string): boolean {
  const user = findUserByNumber(number);
  if (
    !user ||
    !user.activationKeyHash ||
    user.activationKeyHash.length !== keyHash.length ||
    !timingSafeEqual(Buffer.from(user.activationKeyHash), Buffer.from(keyHash)) ||
    user.activated ||
    (user.expirationDate && user.expirationDate.getTime() <= Date.now())
  ) {
    return false;
  }

  return updateUser(number, {
    activationKeyHash: undefined,
    activated: true
  });
}

export function isUserActive(number: string, now = Date.now()): boolean {
  const user = findUserByNumber(number);
  return Boolean(
    user &&
    user.role === 'CLIENT' &&
    user.activated &&
    (!user.expirationDate || user.expirationDate.getTime() > now)
  );
}

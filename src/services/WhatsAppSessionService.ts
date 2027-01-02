import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import makeWASocket, {
  DisconnectReason,
  extractMessageContent,
  jidNormalizedUser,
  normalizeMessageContent,
  useSqliteAuthState,
  type WAMessage,
  type WASocket
} from 'baileys';
import pino from 'pino';

type AuthState = Awaited<ReturnType<typeof useSqliteAuthState>>;
type PairingCodeHandler = (code: string) => Promise<void> | void;

export interface WhatsAppSessionOptions {
  sessionName: string;
  phoneNumber: string;
  onPairingCode?: PairingCodeHandler;
  onPairingError?: (error: unknown) => Promise<void> | void;
  onFatalError?: (error: Error) => Promise<void> | void;
}

export interface NormalizedWhatsAppMessage {
  id: string;
  from: string;
  to: string;
  chatId: string;
  body: string;
  caption: string;
  fromMe: boolean;
  isGroupMsg: boolean;
  broadcast: boolean;
  author: string;
  sender: { id: string; isMe: boolean };
  type: string;
  mimetype: string;
  size: number;
  isMedia: boolean;
  rawMessage: WAMessage;
}

type MessageHandler = (message: NormalizedWhatsAppMessage) => Promise<void> | void;

const sessionInstances = new Set<WhatsAppSession>();
const logger = pino({ level: 'warn' });
const MAX_DEDUPLICATED_MESSAGES = 5000;
const APPENDED_MESSAGE_MAX_AGE_MS = 10 * 60 * 1000;

function baileysJid(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error('O destinatário WhatsApp está vazio.');
  const withServer = trimmed.includes('@') ? trimmed : `${trimmed}@s.whatsapp.net`;
  return jidNormalizedUser(withServer.replace(/@c\.us$/i, '@s.whatsapp.net'));
}

function wppJid(value: string): string {
  if (!value) return '';
  return jidNormalizedUser(value).replace(/@s\.whatsapp\.net$/i, '@c.us');
}

function sessionDatabasePath(sessionName: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(sessionName)) {
    throw new Error('Nome de sessão WhatsApp inválido.');
  }
  const directory = resolve(process.cwd(), 'tokens', 'baileys');
  mkdirSync(directory, { recursive: true });
  return resolve(directory, `${sessionName}.sqlite`);
}

function asTimestampMs(timestamp: unknown): number {
  const seconds = Number(timestamp);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return seconds > 1_000_000_000_000 ? seconds : seconds * 1000;
}

function normalizeMessage(rawMessage: WAMessage, ownJid: string): NormalizedWhatsAppMessage {
  const key = rawMessage.key;
  const chatJid = key.remoteJid ?? '';
  const fromMe = key.fromMe === true;
  const isGroupMsg = chatJid.endsWith('@g.us');
  const content = extractMessageContent(normalizeMessageContent(rawMessage.message));
  const image = content?.imageMessage;
  const video = content?.videoMessage;
  const document = content?.documentMessage;
  const audio = content?.audioMessage;
  const sticker = content?.stickerMessage;
  const body = content?.conversation ?? content?.extendedTextMessage?.text ?? '';
  const caption = image?.caption ?? video?.caption ?? document?.caption ?? '';
  const mediaType = image
    ? 'image'
    : video
      ? 'video'
      : document
        ? 'document'
        : audio
          ? 'audio'
          : sticker
            ? 'sticker'
            : 'chat';
  const mediaSize = image?.fileLength ??
    video?.fileLength ??
    document?.fileLength ??
    audio?.fileLength ??
    sticker?.fileLength ??
    0;
  const senderId = fromMe
    ? ownJid
    : isGroupMsg
      ? key.participant ?? key.participantAlt ?? chatJid
      : chatJid;
  const id = key.id ?? '';

  return {
    id,
    from: wppJid(chatJid),
    to: wppJid(fromMe ? chatJid : ownJid),
    chatId: wppJid(chatJid),
    body,
    caption,
    fromMe,
    isGroupMsg,
    broadcast: chatJid === 'status@broadcast' || chatJid.endsWith('@broadcast'),
    author: wppJid(key.participant ?? key.participantAlt ?? ''),
    sender: { id: wppJid(senderId), isMe: fromMe },
    type: mediaType,
    mimetype: image?.mimetype ??
      video?.mimetype ??
      document?.mimetype ??
      audio?.mimetype ??
      sticker?.mimetype ??
      '',
    size: Number(mediaSize),
    isMedia: Boolean(image || video || document || audio || sticker),
    rawMessage
  };
}

export class WhatsAppSession {
  private readonly handlers = new Set<MessageHandler>();
  private readonly seenMessages = new Map<string, number>();
  private readonly connectedPromise: Promise<void>;
  private resolveConnected!: () => void;
  private rejectConnected!: (error: Error) => void;
  private connected = false;
  private closed = false;
  private fatalErrorHandled = false;
  private pairingInFlight = false;
  private pairingCodeDelivered = false;

  private constructor(
    private readonly socket: WASocket,
    private readonly authState: AuthState,
    private readonly options: WhatsAppSessionOptions
  ) {
    this.connectedPromise = new Promise<void>((resolvePromise, rejectPromise) => {
      this.resolveConnected = resolvePromise;
      this.rejectConnected = rejectPromise;
    });

    this.socket.ev.on('creds.update', () => {
      void this.authState.saveCreds().catch(error => {
        console.error(`Não foi possível salvar as credenciais da sessão ${options.sessionName}:`, error);
      });
    });
    this.socket.ev.on('connection.update', update => {
      this.handleConnectionUpdate(update);
    });
    this.socket.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') return;
      for (const rawMessage of messages) {
        if (type === 'append' && Date.now() - asTimestampMs(rawMessage.messageTimestamp) > APPENDED_MESSAGE_MAX_AGE_MS) {
          continue;
        }
        this.dispatchMessage(rawMessage);
      }
    });
  }

  public static async create(options: WhatsAppSessionOptions): Promise<WhatsAppSession> {
    const authState = await useSqliteAuthState({
      dbPath: sessionDatabasePath(options.sessionName),
      driver: 'node:sqlite'
    });
    const socket = makeWASocket({
      auth: authState.state,
      autoConnect: false,
      reconnect: true,
      logger,
      browser: ['Divu Bot', 'Chrome', '1.0.0'],
      markOnlineOnConnect: false,
      syncFullHistory: false
    });
    const session = new WhatsAppSession(socket, authState, options);
    sessionInstances.add(session);

    void socket.connect().catch(error => {
      if (!session.closed) {
        console.error(`Falha ao iniciar a sessão ${options.sessionName}:`, error);
      }
    });
    return session;
  }

  public static async closeAll(): Promise<void> {
    const errors: unknown[] = [];
    for (const session of [...sessionInstances]) {
      try {
        await session.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) {
      throw new AggregateError(errors, 'Não foi possível encerrar todas as sessões WhatsApp.');
    }
  }

  public waitUntilOpen(): Promise<void> {
    return this.connectedPromise;
  }

  public onAnyMessage(handler: MessageHandler): void {
    this.handlers.add(handler);
  }

  public async sendText(chatId: string, text: string): Promise<void> {
    const result = await this.socket.sendMessage(baileysJid(chatId), await this.marcarTodos(chatId, text).then(m => ({ text: m.texto, mentions: m.mentions })));
    if (!result) throw new Error(`O WhatsApp não confirmou o envio para ${chatId}.`);
    this.guardarEnviada(result.key);
  }

  public async sendImage(
    chatId: string,
    imagePath: string,
    fileName: string,
    caption: string
  ): Promise<void> {
    const image = readFileSync(imagePath);
    const result = await this.socket.sendMessage(baileysJid(chatId), {
      image,
      mimetype: 'image/jpeg',
      fileName,
      ...(await this.marcarTodos(chatId, caption).then(m => ({ caption: m.texto, mentions: m.mentions })))
    });
    if (!result) throw new Error(`O WhatsApp não confirmou o envio da imagem para ${chatId}.`);
    this.guardarEnviada(result.key);
  }

  public async downloadMedia(message: NormalizedWhatsAppMessage): Promise<string> {
    if (!message.isMedia) throw new Error('A mensagem não contém mídia para baixar.');
    const buffer = await this.socket.downloadMediaMessage(
      message.rawMessage,
      'buffer',
      {},
      {
        logger,
        reuploadRequest: rawMessage => this.socket.updateMediaMessage(rawMessage)
      }
    );
    if (buffer.length === 0) throw new Error('O WhatsApp retornou um arquivo de mídia vazio.');
    return `data:${message.mimetype || 'application/octet-stream'};base64,${buffer.toString('base64')}`;
  }

  private listaLimpeza: { ids: string[]; ate: number } = { ids: [], ate: 0 };

  public async listarGruposFechados(): Promise<string> {
    const grupos = Object.values(await this.socket.groupFetchAllParticipating()) as any[];
    const meus = [this.socket.user?.id, this.socket.user?.lid]
      .filter(Boolean).map(id => jidNormalizedUser(id as string));
    const fechados = grupos.filter(g => {
      if (!g.announce || g.isCommunity || g.isCommunityAnnounce) return false;
      const eu = g.participants.find((x: any) =>
        [x.id, x.lid, x.phoneNumber].some(id => id && meus.includes(jidNormalizedUser(id))));
      return Boolean(eu) && !eu.admin;
    }).slice(0, 20);
    this.listaLimpeza = { ids: fechados.map(g => g.id), ate: Date.now() + 10 * 60 * 1000 };
    if (fechados.length === 0) return '✅ Nenhum grupo onde só o admin envia.';
    return ['🧽 *GRUPOS QUE VÃO SAIR*', '',
      ...fechados.map((g, n) => (n + 1) + '. ' + g.subject), '',
      'Para sair, envie */confirmarlimpeza* em até 10 minutos.',
      'Essa ação não pode ser desfeita pelo bot.'].join('\n');
  }

  public async sairDosListados(): Promise<string> {
    const { ids, ate } = this.listaLimpeza;
    this.listaLimpeza = { ids: [], ate: 0 };
    if (ids.length === 0 || Date.now() > ate) return '⚠️ Envie */limpargrupos* primeiro.';
    let saiu = 0;
    for (const id of ids) {
      try {
        await this.socket.groupLeave(id);
        saiu++;
        await this.socket.chatModify({ delete: true, lastMessages: [] }, id).catch(() => {});
      } catch (erro) {
        console.error('Não consegui sair do grupo ' + id, erro);
      }
      await new Promise(ok => setTimeout(ok, 3000));
    }
    return '✅ Saí de ' + saiu + ' de ' + ids.length + ' grupo(s).';
  }

  private ultimoStatus: { key: any; publico: string[] } | null = null;

  private async publicoStatus(): Promise<string[]> {
    const grupos = Object.values(await this.socket.groupFetchAllParticipating()) as any[];
    const ids = grupos.flatMap(g => g.participants.map((x: any) => x.phoneNumber || x.id))
      .concat(this.socket.user?.id ?? '')
      .filter((id: string) => id.endsWith('@s.whatsapp.net'))
      .map((id: string) => jidNormalizedUser(id));
    return [...new Set<string>(ids)].slice(0, 1000);
  }

  private statusGrupos: { jid: string; key: any }[] = [];

  private async publicar(conteudo: any): Promise<string> {
    let meu = '❌';
    try {
      const publico = await this.publicoStatus();
      const enviado = await this.socket.sendMessage('status@broadcast', conteudo,
        { statusJidList: publico, broadcast: true, backgroundColor: '#1f7a4d', font: 1 } as any);
      if (enviado) {
        this.ultimoStatus = { key: enviado.key, publico };
        meu = '✅';
      }
    } catch (erro) {
      console.error('Erro no meu status:', erro);
    }

    const eu = [this.socket.user?.id, this.socket.user?.lid]
      .filter(Boolean).map(id => jidNormalizedUser(id as string));
    const grupos = (Object.values(await this.socket.groupFetchAllParticipating()) as any[]).filter(g => {
      if (g.isCommunity || g.isCommunityAnnounce) return false;
      if (!g.announce) return true;
      return g.participants.some((x: any) => x.admin &&
        [x.id, x.lid, x.phoneNumber].some(id => id && eu.includes(jidNormalizedUser(id))));
    }).slice(0, 30);

    this.statusGrupos = [];
    let falhas = 0;
    for (const g of grupos) {
      try {
        const enviado = await this.socket.sendMessage(g.id, conteudo,
          { groupStatus: true, backgroundColor: '#1f7a4d', font: 1 } as any);
        if (!enviado) throw new Error('sem confirmação');
        this.statusGrupos.push({ jid: g.id, key: enviado.key });
      } catch (erro) {
        falhas++;
        console.error('Erro no status do grupo ' + g.id, erro);
      }
      await new Promise(ok => setTimeout(ok, 5000));
    }
    return 'Meu status: ' + meu + '\nStatus em grupos: ' + this.statusGrupos.length + ' | Falhas: ' + falhas;
  }

  public async statusImagem(message: any, legenda: string): Promise<string> {
    const dados = await this.downloadMedia(message);
    const imagem = Buffer.from(dados.replace(/^data:[^,]*,/, ''), 'base64');
    return this.publicar({ image: imagem, caption: legenda });
  }

  public async statusTexto(texto: string): Promise<string> {
    return this.publicar({ text: texto });
  }

  public async statusFoto(caminho: string, legenda: string): Promise<string> {
    return this.publicar({ image: readFileSync(caminho), caption: legenda, mimetype: 'image/jpeg' });
  }

  public async apagarStatus(): Promise<string> {
    if (!this.ultimoStatus && this.statusGrupos.length === 0) return '⚠️ Não há status recente para apagar.';
    if (this.ultimoStatus) {
      const { key, publico } = this.ultimoStatus;
      await this.socket.sendMessage('status@broadcast', { delete: key }, { statusJidList: publico } as any);
      this.ultimoStatus = null;
    }
    for (const { jid, key } of this.statusGrupos) {
      await this.socket.sendMessage(jid, { delete: key }, { groupStatus: true } as any)
        .catch(erro => console.error('Não apaguei o status em ' + jid, erro));
      await new Promise(ok => setTimeout(ok, 2000));
    }
    this.statusGrupos = [];
    return '🗑️ Pedido para apagar os status enviado.';
  }

  public async mencionarTodos(chatId: string, aviso: string): Promise<void> {
    const jid = baileysJid(chatId);
    const grupo = await this.socket.groupMetadata(jid);
    await this.socket.sendMessage(jid, {
      text: aviso || '📢',
      mentions: grupo.participants.map(p => p.id)
    });
  }

  private async marcarTodos(chatId: string, texto: string): Promise<{ texto: string; mentions?: string[] }> {
    const jid = baileysJid(chatId);
    if (!jid.endsWith('@g.us')) return { texto };
    try {
      const arquivo = 'data/mencionar-' + this.options.phoneNumber.replace(/\D/g, '') + '.json';
      if (JSON.parse(readFileSync(arquivo, 'utf8')).ativo !== true) return { texto };
      const grupo = await this.socket.groupMetadata(jid);
      return { texto: texto, mentions: grupo.participants.map(p => p.id) };
    } catch {
      return { texto };
    }
  }

  public async getAllGroups(): Promise<Array<{ id: string; name: string; formattedTitle: string }>> {
    const groups = await this.socket.groupFetchAllParticipating();
    return Object.values(groups).map(group => ({
      id: group.id,
      name: group.subject,
      formattedTitle: group.subject
    }));
  }

  public async getPnLidEntry(identifier: string): Promise<{
    phoneNumber?: { id: string; _serialized: string };
    lid?: { id: string; _serialized: string };
  }> {
    const normalized = baileysJid(identifier);
    let phoneNumber: string | null = normalized.endsWith('@lid')
      ? await this.socket.signalRepository.lidMapping.getPNForLID(normalized)
      : normalized;
    let lid: string | null = normalized.endsWith('@lid')
      ? normalized
      : await this.socket.signalRepository.lidMapping.getLIDForPN(normalized);

    if (phoneNumber) phoneNumber = wppJid(phoneNumber);
    if (lid) lid = jidNormalizedUser(lid);
    return {
      phoneNumber: phoneNumber ? { id: phoneNumber, _serialized: phoneNumber } : undefined,
      lid: lid ? { id: lid, _serialized: lid } : undefined
    };
  }

  private arquivoEnviadas(): string {
    const pasta = resolve(process.cwd(), 'data');
    mkdirSync(pasta, { recursive: true });
    return resolve(pasta, 'enviadas-' + this.options.sessionName + '.json');
  }

  private lerEnviadas(): any[] {
    try { return JSON.parse(readFileSync(this.arquivoEnviadas(), 'utf8')); } catch { return []; }
  }

  private guardarEnviada(key: any): void {
    if (!key?.remoteJid?.endsWith('@g.us')) return;
    this.ultimas.set(key.remoteJid, { key, messageTimestamp: Math.floor(Date.now() / 1000) });
    writeFileSync(this.arquivoEnviadas(), JSON.stringify([...this.lerEnviadas(), key]));
  }

  public async clearChat(chatId: string, _includeStarred = false): Promise<boolean> {
    const jid = baileysJid(chatId);
    const ultima = this.ultimas.get(jid);
    if (ultima) await this.socket.chatModify({ clear: true, lastMessages: [ultima] } as any, jid);
    return true;
  }

  private ultimas = new Map<string, any>();

  public async limparConversas(): Promise<string> {
    let limpos = 0;
    let falhas = 0;
    for (const jid of [...this.ultimas.keys()]) {
      try {
        await this.clearChat(jid);
        limpos++;
      } catch (erro) {
        falhas++;
        console.error('Não consegui limpar a conversa ' + jid, erro);
      }
      await new Promise(ok => setTimeout(ok, 1000));
    }
    if (limpos + falhas === 0) return '⚠️ Ainda não recebi mensagens dos grupos. Tente daqui a alguns minutos.';
    return '🧼 Pedido de limpeza enviado para ' + limpos + ' grupo(s). Falhas: ' + falhas + '.';
  }

  private relogio: ReturnType<typeof setInterval> | null = null;
  private relogioLido = false;

  private arquivoRelogio(): string {
    return 'data/limpeza-' + this.options.sessionName + '.json';
  }

  private ligarRelogio(minutos: number): void {
    if (this.relogio) clearInterval(this.relogio);
    this.relogio = null;
    if (minutos <= 0) return;
    this.relogio = setInterval(() => {
      this.limparConversas()
        .then(resultado => console.log('Limpeza automática: ' + resultado))
        .catch(erro => console.error('Erro na limpeza automática:', erro));
    }, minutos * 60 * 1000);
  }

  private retomarRelogio(): void {
    if (this.relogioLido) return;
    this.relogioLido = true;
    try {
      this.ligarRelogio(JSON.parse(readFileSync(this.arquivoRelogio(), 'utf8')).minutos);
    } catch {}
  }

  public definirLimpezaAutomatica(minutos: number): string {
    if (!Number.isInteger(minutos) || (minutos !== 0 && (minutos < 5 || minutos > 1440))) {
      return '⏱️ Use /apagarmensagem MINUTOS (de 5 a 1440). Para desligar: /apagarmensagem 0';
    }
    mkdirSync('data', { recursive: true });
    writeFileSync(this.arquivoRelogio(), JSON.stringify({ minutos }));
    this.relogioLido = true;
    this.ligarRelogio(minutos);
    return minutos === 0
      ? '⛔ Limpeza automática desligada.'
      : '✅ Vou limpar as conversas dos grupos a cada ' + minutos + ' minutos.';
  }

  public async close(): Promise<void> {
    if (this.relogio) clearInterval(this.relogio);
    if (this.closed) return;
    this.closed = true;
    try {
      await this.authState.saveCreds();
      await this.socket.end(undefined);
    } finally {
      this.authState.close();
      sessionInstances.delete(this);
    }
  }

  private handleConnectionUpdate(update: { connection?: string; qr?: string; lastDisconnect?: { error?: Error } }): void {
    if (this.closed) return;
    if (update.qr && !this.pairingCodeDelivered && !this.pairingInFlight) {
      void this.requestPairingCode();
    }

    if (update.connection === 'open') {
      this.connected = true;
      this.resolveConnected();
      console.log(`✅ Sessão WhatsApp ${this.options.sessionName} conectada.`);
      return;
    }

    if (update.connection !== 'close') return;
    const error = update.lastDisconnect?.error ?? new Error('A conexão WhatsApp foi encerrada.');
    const statusCode = Number(
      (error as Error & { output?: { statusCode?: number } }).output?.statusCode
    );
    console.warn(`Conexão da sessão ${this.options.sessionName} encerrada. Código: ${statusCode || 'desconhecido'}.`);
    if (statusCode === DisconnectReason.loggedOut) {
      this.handleFatalError(new Error(`A sessão ${this.options.sessionName} foi desconectada pelo WhatsApp. É necessário parear novamente.`));
    } else if (!this.connected && this.socket.getStatus() === 'destroyed') {
      this.handleFatalError(error);
    }
  }

  private async requestPairingCode(): Promise<void> {
    this.pairingInFlight = true;
    try {
      const code = await this.socket.requestPairingCode(this.options.phoneNumber.replace(/\D/g, ''));
      await this.options.onPairingCode?.(code);
      this.pairingCodeDelivered = true;
    } catch (error) {
      console.error(`Não foi possível gerar ou entregar o código de pareamento da sessão ${this.options.sessionName}:`, error);
      try {
        await this.options.onPairingError?.(error);
      } catch (notificationError) {
        console.error(`Não foi possível avisar sobre a falha de pareamento da sessão ${this.options.sessionName}:`, notificationError);
      }
    } finally {
      this.pairingInFlight = false;
    }
  }

  private handleFatalError(error: Error): void {
    if (this.fatalErrorHandled) return;
    this.fatalErrorHandled = true;
    this.rejectConnected(error);
    if (!this.connected) return;
    try {
      const result = this.options.onFatalError?.(error);
      if (result instanceof Promise) {
        void result.catch(callbackError => {
          console.error(`Falha ao tratar o encerramento da sessão ${this.options.sessionName}:`, callbackError);
        });
      }
    } catch (callbackError) {
      console.error(`Falha ao tratar o encerramento da sessão ${this.options.sessionName}:`, callbackError);
    }
  }

  private dispatchMessage(rawMessage: WAMessage): void {
    this.retomarRelogio();
    if (rawMessage.key.remoteJid?.endsWith('@g.us')) {
      this.ultimas.set(rawMessage.key.remoteJid, { key: rawMessage.key, messageTimestamp: rawMessage.messageTimestamp });
    }
    const id = rawMessage.key.id;
    if (id) {
      const messageKey = `${rawMessage.key.remoteJid ?? ''}:${id}`;
      if (this.seenMessages.has(messageKey)) return;
      this.seenMessages.set(messageKey, Date.now());
      if (this.seenMessages.size > MAX_DEDUPLICATED_MESSAGES) {
        const oldestId = this.seenMessages.keys().next().value;
        if (oldestId) this.seenMessages.delete(oldestId);
      }
    }

    const ownJid = wppJid(this.socket.user?.id ?? '');
     const message = normalizeMessage(rawMessage, ownJid);
         // Reconhece a conversa consigo mesmo quando o WhatsApp usa @lid
    const ownLid = jidNormalizedUser(this.socket.user?.lid ?? '');
    const chatJid = jidNormalizedUser(rawMessage.key.remoteJid ?? '');
    if (message.fromMe && ownLid && chatJid === ownLid) {
      message.to = message.sender.id;
    }
    for (const handler of this.handlers) {
      void Promise.resolve(handler(message)).catch(error => {
        console.error(`Erro ao processar mensagem na sessão ${this.options.sessionName}:`, error);
      });
    }
  }
}

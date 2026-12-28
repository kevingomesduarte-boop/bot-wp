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
    const result = await this.socket.sendMessage(baileysJid(chatId), { text });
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
      caption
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
    writeFileSync(this.arquivoEnviadas(), JSON.stringify([...this.lerEnviadas(), key]));
  }

  public async clearChat(chatId: string, _includeStarred = false): Promise<boolean> {
    const jid = baileysJid(chatId);
    const key = this.lerEnviadas().find(item => item.remoteJid === jid);
    if (!key) return true;
    await this.socket.sendMessage(jid, { delete: key });
    writeFileSync(this.arquivoEnviadas(), JSON.stringify(this.lerEnviadas().filter(item => item.id !== key.id)));
    return true;
  }

  public async close(): Promise<void> {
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

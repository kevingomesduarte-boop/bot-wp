import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { decode as decodeBmp } from 'bmp-js';
import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';
import {
  createContentQueueItem,
  deleteContentQueueItem,
  getContentQueue,
  updateContentQueueImageCaption
} from '../database/memory.db';
import type { ContentItem } from '../models/ContentItem';
import { currentTenantId } from './TenantContext';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_BMP_PIXELS = 30_000_000;
const PHOTO_REQUEST_TTL_MS = 10 * 60 * 1000;

interface PendingPhotoRequest {
  caption: string;
  createdAt: number;
}

export interface PhotoQueueResult {
  message: string;
  saved: boolean;
}

const pendingPhotoRequests = new Map<string, PendingPhotoRequest>();
const processingPhotoTenants = new Set<string>();
const claimedPendingPhotoMessages = new Map<string, number>();

function mediaDirectory(): string {
  const tenantId = currentTenantId().replace(/\D/g, '') || 'admin';
  return resolve(process.cwd(), 'data', 'tenants', tenantId, 'media');
}

function mediaPath(mediaFile: string): string {
  if (
    basename(mediaFile) !== mediaFile ||
    !/^[0-9a-f-]+\.(?:jpg|png|webp)$/i.test(mediaFile)
  ) {
    throw new Error('Nome de arquivo de mídia inválido na fila de conteúdo.');
  }
  return resolve(mediaDirectory(), mediaFile);
}

async function converterParaJpeg(buffer: Buffer): Promise<Buffer> {
  if (buffer.toString('ascii', 0, 2) === 'BM') {
    if (buffer.length < 54) {
      throw new Error('Cabeçalho BMP incompleto.');
    }

    const width = buffer.readUInt32LE(18);
    const height = Math.abs(buffer.readInt32LE(22));
    const pixelCount = width * height;
    if (
      width === 0 ||
      height === 0 ||
      !Number.isSafeInteger(pixelCount) ||
      pixelCount > MAX_BMP_PIXELS
    ) {
      throw new Error('Dimensões BMP inválidas ou muito grandes.');
    }

    const decoded = decodeBmp(buffer);
    const rgba = Buffer.allocUnsafe(decoded.data.length);
    for (let index = 0; index < decoded.data.length; index += 4) {
      rgba[index] = decoded.data[index + 3] ?? 0;
      rgba[index + 1] = decoded.data[index + 2] ?? 0;
      rgba[index + 2] = decoded.data[index + 1] ?? 0;
      rgba[index + 3] = decoded.data[index] ?? 255;
    }
    return sharp(rgba, {
      raw: { width: decoded.width, height: decoded.height, channels: 4 }
    })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 90 })
      .toBuffer();
  }

  return sharp(buffer)
    .rotate()
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 90 })
    .toBuffer();
}

export class ContentQueueService {
  public static isImageAttachment(message: any): boolean {
    const mimeType = String(message.mimetype ?? message._data?.mimetype ?? '')
      .split(';')[0]?.toLowerCase() ?? '';
    const size = Number(message.size);
    return message.isMedia === true ||
      message.type === 'image' ||
      message.type === 'document' ||
      message.type === 'sticker' ||
      mimeType.startsWith('image/') ||
      (Number.isFinite(size) && size > 0) ||
      Boolean(message.mediaKey || message.directPath || message.deprecatedMms3Url);
  }

  public static claimPendingPhotoMessage(message: any): boolean {
    const rawId = typeof message.id === 'string'
      ? message.id
      : String(message.id?._serialized ?? '');
    if (!rawId) return true;

    const now = Date.now();
    for (const [key, claimedAt] of claimedPendingPhotoMessages) {
      if (now - claimedAt > PHOTO_REQUEST_TTL_MS) {
        claimedPendingPhotoMessages.delete(key);
      }
    }

    const key = `${currentTenantId()}:${rawId}`;
    if (claimedPendingPhotoMessages.has(key)) return false;
    claimedPendingPhotoMessages.set(key, now);
    return true;
  }

  public static solicitarFoto(legenda: string): string {
    pendingPhotoRequests.set(currentTenantId(), {
      caption: legenda.trim(),
      createdAt: Date.now()
    });
    return '📷 Pedido recebido. Agora envie a imagem em outra mensagem. Se quiser, inclua a legenda no comando: /foto SUA LEGENDA. O pedido expira em 10 minutos.';
  }

  public static temFotoPendente(): boolean {
    const tenantId = currentTenantId();
    const request = pendingPhotoRequests.get(tenantId);
    if (!request) return false;
    if (Date.now() - request.createdAt > PHOTO_REQUEST_TTL_MS) {
      pendingPhotoRequests.delete(tenantId);
      return false;
    }
    return true;
  }

  public static adicionarTexto(texto: string): string {
    const content = texto.trim();
    if (!content) {
      return '📝 Envie o texto junto com o comando. Exemplo: /texto Sua mensagem para divulgar.';
    }

    const item: ContentItem = {
      id: uuidv4(),
      type: 'text',
      content,
      createdAt: new Date()
    };
    createContentQueueItem(item);

    return `✅ Texto salvo na fila como item ${getContentQueue().length}.`;
  }

  public static adicionarLegendaUltimaFoto(legenda: string): string {
    const caption = legenda.trim();
    if (!caption) {
      return '📝 Envie a legenda após o comando. Exemplo: /legenda Texto da foto.';
    }

    const queue = getContentQueue();
    const lastImage = [...queue].reverse().find(item => item.type === 'image');
    if (!lastImage) {
      return '❌ Não há foto na fila. Envie /foto e mande a imagem primeiro.';
    }

    if (!updateContentQueueImageCaption(lastImage.id, caption)) {
      throw new Error(`Não foi possível atualizar a legenda da imagem ${lastImage.id}.`);
    }

    const itemNumber = queue.findIndex(item => item.id === lastImage.id) + 1;
    return `✅ Legenda atualizada para a última foto da fila (item ${itemNumber}).`;
  }

  public static async adicionarFoto(
    client: any,
    message: any,
    legenda: string
  ): Promise<PhotoQueueResult> {
    return this.salvarFoto(client, message, legenda);
  }

  public static async adicionarFotoPendente(
    client: any,
    message: any,
    legendaAlternativa: string
  ): Promise<PhotoQueueResult> {
    const tenantId = currentTenantId();
    if (!this.temFotoPendente()) {
      return {
        message: '⌛ O pedido para enviar a foto expirou. Envie /foto e tente novamente.',
        saved: false
      };
    }
    const request = pendingPhotoRequests.get(tenantId);
    if (!request) {
      throw new Error('O pedido de foto pendente desapareceu antes do processamento.');
    }
    if (processingPhotoTenants.has(tenantId)) {
      return {
        message: '⏳ Já estou processando uma imagem deste pedido. Aguarde um momento.',
        saved: false
      };
    }

    processingPhotoTenants.add(tenantId);
    try {
      const result = await this.salvarFoto(
        client,
        message,
        request.caption || legendaAlternativa,
        true
      );
      if (result.saved && pendingPhotoRequests.get(tenantId) === request) {
        pendingPhotoRequests.delete(tenantId);
      }
      return result;
    } finally {
      processingPhotoTenants.delete(tenantId);
    }
  }

  private static async salvarFoto(
    client: any,
    message: any,
    legenda: string,
    aceitarAnexoSemMarcador = false
  ): Promise<PhotoQueueResult> {
    const size = Number(message.size);
    if (Number.isFinite(size) && size > MAX_IMAGE_BYTES) {
      return { message: '❌ A imagem deve ter no máximo 10 MB.', saved: false };
    }
    if (!aceitarAnexoSemMarcador && !this.isImageAttachment(message)) {
      return {
        message: '📷 Envie /foto primeiro e, em seguida, anexe um arquivo de imagem.',
        saved: false
      };
    }

    const downloaded = await client.downloadMedia(message);
    const dataUri = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(downloaded);
    const encoded = dataUri?.[2] ?? downloaded;
    if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
      throw new Error('O WhatsApp retornou dados inválidos para a imagem.');
    }

    const buffer = Buffer.from(encoded, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      return { message: '❌ A imagem deve ter entre 1 byte e 10 MB.', saved: false };
    }

    let jpegBuffer: Buffer;
    try {
      jpegBuffer = await converterParaJpeg(buffer);
    } catch (erro) {
      console.warn('❌ Não foi possível converter o anexo para imagem:', erro);
      return {
        message: '❌ O anexo não é um formato de imagem compatível ou está danificado.',
        saved: false
      };
    }

    if (jpegBuffer.length === 0 || jpegBuffer.length > MAX_IMAGE_BYTES) {
      return { message: '❌ A imagem convertida deve ter no máximo 10 MB.', saved: false };
    }

    const id = uuidv4();
    const mediaFile = `${id}.jpg`;
    const path = mediaPath(mediaFile);
    mkdirSync(mediaDirectory(), { recursive: true });
    writeFileSync(path, jpegBuffer, { flag: 'wx' });

    const item: ContentItem = {
      id,
      type: 'image',
      content: legenda.trim(),
      mediaFile,
      createdAt: new Date()
    };
    try {
      createContentQueueItem(item);
    } catch (erro) {
      unlinkSync(path);
      throw erro;
    }

    return {
      message: `✅ Imagem ${getContentQueue().length} salva na fila${item.content ? ' com legenda.' : '.'}`,
      saved: true
    };
  }

  public static listar(): string {
    const itens = getContentQueue();
    if (itens.length === 0) {
      return '📭 A fila está vazia. Use /texto SUA MENSAGEM ou envie /foto e, em seguida, a imagem.';
    }

    return [
      `📋 *Fila de conteúdo (${itens.length})*`,
      '',
      ...itens.flatMap((item, index) => [
        `${index + 1}. ${item.type === 'image' ? '📷 Foto' : '📝 Texto'}`,
        item.content ? item.content.slice(0, 180) : 'Sem legenda.',
        ''
      ]),
      'Para remover um item, use /excluirconteudo NÚMERO.'
    ].join('\n');
  }

  public static excluir(indice: number): string {
    if (!Number.isSafeInteger(indice) || indice < 1) {
      return '❌ Informe o número do item. Exemplo: /excluirconteudo 1.';
    }
    const item = getContentQueue()[indice - 1];
    if (!item) return '❌ Item não encontrado. Confira a fila com /conteudo.';

    let midiaAusente = false;
    if (item.type === 'image') {
      const path = mediaPath(item.mediaFile);
      if (existsSync(path)) {
        unlinkSync(path);
      } else {
        midiaAusente = true;
      }
    }

    if (!deleteContentQueueItem(item.id)) {
      throw new Error(`Não foi possível remover o item ${item.id} da fila.`);
    }

    return midiaAusente
      ? `🗑️ Item ${indice} removido. A imagem já não estava no armazenamento.`
      : `🗑️ Item ${indice} removido da fila.`;
  }

  public static ultimaFoto(): any {
    return [...getContentQueue()].reverse().find(item => item.type === 'image');
  }

  public static caminhoDaMidia(mediaFile: string): string {
    return mediaPath(mediaFile);
  }
}

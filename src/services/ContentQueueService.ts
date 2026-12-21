import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import {
  createContentQueueItem,
  deleteContentQueueItem,
  getContentQueue
} from '../database/memory.db';
import type { ContentItem } from '../models/ContentItem';
import { currentTenantId } from './TenantContext';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp'
};

function extensionForMime(mimeType: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(IMAGE_EXTENSIONS, mimeType)
    ? IMAGE_EXTENSIONS[mimeType]
    : undefined;
}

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

export class ContentQueueService {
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

  public static async adicionarFoto(client: any, message: any, legenda: string): Promise<string> {
    const mimeFromMessage = String(message.mimetype ?? '').split(';')[0]?.toLowerCase() ?? '';
    const size = Number(message.size);
    if (Number.isFinite(size) && size > MAX_IMAGE_BYTES) {
      return '❌ A imagem deve ter no máximo 10 MB.';
    }
    if (!message.isMedia || !extensionForMime(mimeFromMessage)) {
      return '📷 Envie uma foto com a legenda começando por /foto. Formatos aceitos: JPG, PNG e WEBP.';
    }

    const downloaded = await client.downloadMedia(message);
    const dataUri = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(downloaded);
    const mimeType = (dataUri?.[1] ?? mimeFromMessage).toLowerCase();
    const extension = extensionForMime(mimeType);
    if (!extension) {
      return '❌ A imagem recebida não está em um formato aceito. Envie JPG, PNG ou WEBP.';
    }
    const encoded = dataUri?.[2] ?? downloaded;
    if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
      throw new Error('O WhatsApp retornou dados inválidos para a imagem.');
    }

    const buffer = Buffer.from(encoded, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      return '❌ A imagem deve ter entre 1 byte e 10 MB.';
    }

    const id = uuidv4();
    const mediaFile = `${id}.${extension}`;
    const path = mediaPath(mediaFile);
    mkdirSync(mediaDirectory(), { recursive: true });
    writeFileSync(path, buffer, { flag: 'wx' });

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

    return `✅ Foto ${getContentQueue().length} salva na fila${item.content ? ' com legenda.' : '.'}`;
  }

  public static listar(): string {
    const itens = getContentQueue();
    if (itens.length === 0) {
      return '📭 A fila está vazia. Use /texto SUA MENSAGEM ou envie uma foto com a legenda /foto SUA LEGENDA.';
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

  public static caminhoDaMidia(mediaFile: string): string {
    return mediaPath(mediaFile);
  }
}

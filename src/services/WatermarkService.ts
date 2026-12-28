import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { BOT_CONFIG } from '../config/bot.config';

const settingsPath = resolve(process.cwd(), 'data', 'watermark-settings.json');

export class WatermarkService {
  private static enabled = false;

  public static async carregar(): Promise<void> {
    let conteudo: string;

    try {
      conteudo = await readFile(settingsPath, 'utf8');
    } catch (erro) {
      if (
        typeof erro === 'object' &&
        erro !== null &&
        'code' in erro &&
        erro.code === 'ENOENT'
      ) {
        return;
      }
      throw erro;
    }

    let configuracao: unknown;
    try {
      configuracao = JSON.parse(conteudo);
    } catch (erro) {
      throw new Error(`Configuração inválida em ${settingsPath}.`, { cause: erro });
    }

    if (
      typeof configuracao !== 'object' ||
      configuracao === null ||
      !('enabled' in configuracao) ||
      typeof configuracao.enabled !== 'boolean'
    ) {
      throw new Error(`A configuração enabled está ausente ou inválida em ${settingsPath}.`);
    }

    this.enabled = configuracao.enabled;
  }

  public static isAtiva(): boolean {
    return this.enabled;
  }

  public static async definirAtiva(ativa: boolean): Promise<void> {
    await mkdir(dirname(settingsPath), { recursive: true });
    await writeFile(settingsPath, JSON.stringify({ enabled: ativa }, null, 2), 'utf8');
    this.enabled = ativa;
  }

  public static aplicar(texto: string): string {
    if (!this.enabled) {
      return texto;
    }

    return [
      texto.trimEnd(),
      '',
      '━━━━━━━━━━━━━━━━━━',
      '📢 *Divulgações Resolvix*',
      '📞 Contato: (92) 98587-0610',
      '🔗 https://wa.me/5592985870610'
    ].join('\n');
  }
}

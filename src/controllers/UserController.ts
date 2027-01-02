// ==============================================
// CONTROLADOR DO USUÁRIO / CLIENTE
// Comandos que o cliente pode usar (só os liberados pelo ADM!)
// ==============================================

import { findUserByNumber } from '../database/memory.db';
import { BOT_CONFIG } from '../config/bot.config';
import { AdminController } from './AdminController';

export class UserController {

  public static entrarEmGrupos(texto: string): string {
    const textoSemComando = texto.replace(/^\/entra\s*/i, '').trim();

    if (!textoSemComando) {
      return [
        '⚠️ *Link do grupo não informado*',
        '',
        'Envie o link de convite após o comando.',
        '',
        '*Exemplo:*',
        '`/entra https://chat.whatsapp.com/SEU-CODIGO`',
        '',
        'Para vários grupos, separe os links com espaços ou em linhas diferentes.'
      ].join('\n');
    }

    const links = [...textoSemComando.matchAll(/(?:https?:\/\/)?chat\.whatsapp\.com\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?/gi)]
      .map(match => match[0])
      .map(link => /^https?:\/\//i.test(link) ? link : `https://${link}`)
      .filter((link, indice, lista) => lista.findIndex(item => item.toLowerCase() === link.toLowerCase()) === indice);

    if (links.length === 0) {
      return [
        '❌ *Nenhum link de convite válido foi encontrado*',
        '',
        'Os links devem usar o domínio chat.whatsapp.com.',
        '',
        '*Exemplo:*',
        '`/entra https://chat.whatsapp.com/SEU-CODIGO`'
      ].join('\n');
    }

    return [
      '📲 *Entre nos grupos pelo seu WhatsApp*',
      '',
      'Toque em um link e confirme a entrada no WhatsApp.',
      'Se o grupo exigir aprovação, aguarde a aprovação dos administradores.',
      '',
      ...links.map((link, indice) => `🔗 *Grupo ${indice + 1}:* ${link}`)
    ].join('\n');
  }

  // 📋 /menu
  public static menu(numeroCliente: string): string {
    const cliente = findUserByNumber(numeroCliente);
    if (!cliente) {
      return [
        '🔒 *Acesso não autorizado*',
        '',
        'Este número ainda não está cadastrado neste sistema.',
        '',
        '📞 Entre em contato com o administrador',
        'e solicite a liberação deste número.'
      ].join('\n');
    }

    const numeroAdminCompleto = BOT_CONFIG.adminNumber.replace(/\D/g, '');
    const numeroAdminContato = numeroAdminCompleto.startsWith('55')
      ? numeroAdminCompleto.slice(2)
      : numeroAdminCompleto;
    const tem = (permissao: string): boolean => cliente.permissions.includes(permissao);

    const detalhes: Record<string, string> = {
      texto: '✍️ */texto* MENSAGEM\n     Salva um texto',
      foto: '📷 */foto*\n     Depois envie a imagem\n🏷️ */legenda* TEXTO\n     Legenda da última foto',
      conteudo: '📋 */conteudo*\n     Mostra a sua fila',
      excluirconteudo: '🗑️ */excluirconteudo* NÚMERO\n     Apaga um item da fila',
      buscagrupo: '🔎 */buscagrupo*\n     Busca todos os seus grupos',
      confirmagrupos: '✅ */confirmagrupos*\n     Confirma quem vai receber\n📣 */mencionar* TEXTO\n     Envie dentro do grupo\n     Aqui: ativar | desativar',
      listargrupos: '📋 */listargrupos*\n     Mostra os grupos e o status',
      removergruposinativos: '🧽 */removergruposinativos*\n     Limpa os grupos inativos\n🚪 */limpargrupos*\n     Mostra grupos fechados\n✔️ */confirmarlimpeza*\n     Sai dos grupos mostrados',
      entra: '🔗 */entra* LINK\n     Abre o convite de um grupo',
      disparar: '🧪 */disparar*\n     Envia 1 vez para os grupos\n📸 */status*\n     Publica no seu status\n🖼️ */statusfoto*\n     Escreva na legenda da foto',
      iniciardisparo: '▶️ */iniciardisparo*\n     Liga o envio automático',
      tempo: '⏱️ */tempo* MINUTOS\n     Intervalo entre os envios',
      parardisparo: '⏹️ */parardisparo*\n     Desliga o envio',
      apagarmensagem: '🧹 */apagarmensagem* MINUTOS\n     Limpa a conversa no seu celular\n🧼 */limparconversas*\n     Limpa os grupos agora'
    };

    const secao = (titulo: string, comandos: string[]): string => {
      const liberados = comandos.filter(comando => tem(comando));
      if (liberados.length === 0) return '';
      return ['', '┏━━ ' + titulo, '', ...liberados.map(c => detalhes[c] ?? '• /' + c)].join('\n');
    };

    const secoes = [
      secao('👥 *GRUPOS*', ['buscagrupo', 'confirmagrupos', 'listargrupos', 'removergruposinativos', 'entra']),
      secao('📝 *CONTEÚDO*', ['texto', 'foto', 'conteudo', 'excluirconteudo']),
      secao('🚀 *ENVIO*', ['disparar', 'iniciardisparo', 'tempo', 'parardisparo', 'apagarmensagem'])
    ].filter(Boolean);

    return [
      '╔══════════════════╗',
      '   📣 *PAINEL DO CLIENTE*',
      '╚══════════════════╝',
      '',
      '*PASSO A PASSO*',
      '1️⃣ Busque e confirme os grupos',
      '2️⃣ Salve um texto ou foto',
      '3️⃣ Inicie o envio',
      ...(secoes.length > 0 ? secoes : ['', '⏳ Nenhum comando liberado ainda.']),
      '',
      '━━━━━━━━━━━━━━━━━━━━',
      'ℹ️ */menu* abre este painel',
      '📞 Ajuda: ' + numeroAdminContato
    ].join('\n');
  }

  // 👥 /listargrupos
  public static listarGrupos(): string {
    return AdminController.listarGrupos();
  }

}

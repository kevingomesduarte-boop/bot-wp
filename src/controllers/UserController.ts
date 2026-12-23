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

    const secaoComandos = (titulo: string, comandos: string[]): string => {
      const liberados = comandos.filter(comando => tem(comando));
      if (liberados.length === 0) return '';

      const detalhes: Record<string, string> = {
        listargrupos: '📋 `/listargrupos` — confira os grupos cadastrados.',
        buscagrupo: '🔎 `/buscagrupo` — encontra e cadastra todos os grupos em que sua conta participa.',
        confirmagrupos: '✅ `/confirmagrupos` — confirma os grupos ativos e os habilita para divulgação.',
        removergruposinativos: '🗑️ `/removergruposinativos` — remove grupos inativos ou dos quais você saiu.',
        texto: '✍️ `/texto SUA MENSAGEM` — salva um texto na fila.',
        foto: '📷 Envie `/foto` e depois mande a imagem. Após salvá-la, envie `/legenda TEXTO` para adicionar ou atualizar a legenda da última foto. O bot converte formatos comuns para JPG.',
        conteudo: '📋 `/conteudo` — mostra os textos e fotos da fila.',
        excluirconteudo: '🗑️ `/excluirconteudo NÚMERO` — apaga um item da fila.',
        apagarmensagem: '🧹 `/apagarmensagem MINUTOS` — após cada novo envio, limpa todo o histórico local do grupo na conta pareada, inclusive as mensagens recebidas. Não apaga o histórico dos outros participantes.',
        entra: '🔗 `/entra LINK` — mostra o convite para você abrir e entrar no grupo.',
        disparar: '🧪 `/disparar` — envia o primeiro item da fila uma vez para cada grupo ativo e informa o resultado de cada envio. É um envio real.',
        iniciardisparo: '🚀 `/iniciardisparo` — inicia a divulgação automática da fila usando o intervalo definido em `/tempo`.',
        tempo: '⏱️ `/tempo MINUTOS` — define o intervalo entre os disparos automáticos.',
        parardisparo: '⏹️ `/parardisparo` — interrompe a divulgação.',
      };

      return [
        '',
        titulo,
        ...liberados.map(comando => detalhes[comando] ?? `• \`/${comando}\``)
      ].join('\n');
    };

    const passos: string[] = [];
    if (tem('texto') || tem('foto')) passos.push('1️⃣ Salve textos e fotos que deseja divulgar.');
    if (tem('listargrupos') || tem('buscagrupo')) passos.push('2️⃣ Confira ou localize os grupos que receberão as divulgações.');
    if (tem('iniciardisparo')) passos.push('3️⃣ Inicie o envio com `/iniciardisparo`.');
    if (tem('parardisparo')) passos.push('4️⃣ Para parar, envie `/parardisparo`.');

    const secoes = [
      secaoComandos('*📝 1. Conteúdo para enviar*', [
        'texto', 'foto', 'conteudo', 'excluirconteudo'
      ]),
      secaoComandos('*👥 2. Grupos que vão receber*', [
        'listargrupos', 'buscagrupo', 'confirmagrupos', 'removergruposinativos', 'entra'
      ]),
      secaoComandos('*🚀 3. Iniciar e controlar o envio*', [
        'disparar', 'iniciardisparo', 'tempo', 'parardisparo', 'apagarmensagem'
      ]),
    ].filter(Boolean);

    return [
      '📣 *PAINEL DE DIVULGAÇÃO*',
      '',
      '👋 Aqui você prepara o conteúdo e escolhe os grupos que vão recebê-lo.',
      '',
      ...(passos.length > 0 ? ['*Para começar:*', ...passos, ''] : []),
      '━━━━━━━━━━━━━━━━━━━━',
      ...(secoes.length > 0 ? secoes : [
        '',
        '*⏳ Painel ainda não configurado*',
        'Ainda não há comandos liberados para sua conta.',
        'Peça ao administrador para liberar o acesso.'
      ]),
      '',
      '━━━━━━━━━━━━━━━━━━━━',
      '',
      '💡 `/disparar` faz um teste real do primeiro item da fila em cada grupo ativo. Para iniciar a automação, use `/iniciardisparo`; defina o intervalo com `/tempo MINUTOS`.',
      'ℹ️ Envie `/menu` ou `/ajuda` para abrir este painel novamente.',
      `📞 Se precisar de ajuda, fale com o administrador: ${numeroAdminContato}.`,
    ].join('\n');
  }

  // 👥 /listargrupos
  public static listarGrupos(): string {
    return AdminController.listarGrupos();
  }

}

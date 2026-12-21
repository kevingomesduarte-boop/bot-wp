// ==============================================
// CONTROLADOR DO USUÁRIO / CLIENTE
// Comandos que o cliente pode usar (só os liberados pelo ADM!)
// ==============================================

import { findUserByNumber } from '../database/memory.db';
import { AdminController } from './AdminController';

export class UserController {

  public static entrarEmGrupos(texto: string): string {
    const textoSemComando = texto.replace(/^\/entra\s*/i, '').trim();

    if (!textoSemComando) {
      return [
        '⚠️ *Link do grupo não informado*',
        '',
        'Envie o link de convite depois do comando.',
        '',
        '*Exemplo:*',
        '`/entra https://chat.whatsapp.com/SEU-CODIGO`',
        '',
        'Para vários grupos, separe os links por espaço ou linha.'
      ].join('\n');
    }

    const links = [...textoSemComando.matchAll(/(?:https?:\/\/)?chat\.whatsapp\.com\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?/gi)]
      .map(match => match[0])
      .map(link => /^https?:\/\//i.test(link) ? link : `https://${link}`)
      .filter((link, indice, lista) => lista.findIndex(item => item.toLowerCase() === link.toLowerCase()) === indice);

    if (links.length === 0) {
      return [
        '❌ *Nenhum link de convite válido encontrado*',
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
      'Se o grupo exigir aprovação, aguarde os administradores.',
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
        'Você ainda não está cadastrado neste sistema.',
        '',
        '📞 Entre em contato com o administrador',
        'e solicite a liberação do seu número.'
      ].join('\n');
    }

    const tem = (permissao: string): boolean => cliente.permissions.includes(permissao);

    const secaoComandos = (titulo: string, comandos: string[]): string => {
      const liberados = comandos.filter(comando => tem(comando));
      if (liberados.length === 0) return '';

      const detalhes: Record<string, string> = {
        listargrupos: '📋 `/listargrupos` — confira os grupos cadastrados.',
        listarmensagens: '📋 `/listarmensagens` — confira seus modelos com nome.',
        cadastrargrupo: '➕ `/cadastrargrupo NUMERO NOME` — adiciona um grupo à lista.',
        editargrupo: '✏️ `/editargrupo NUMERO NOME` — muda o nome de um grupo.',
        excluirgrupo: '🗑️ `/excluirgrupo NUMERO` — tira um grupo da lista.',
        criarmensagem: '🧩 `/criarmensagem NOME TEXTO` — salva um modelo com nome.',
        editarmensagem: '✏️ `/editarmensagem NOME TEXTO` — altera um modelo com nome.',
        excluirmensagem: '🗑️ `/excluirmensagem NOME` — apaga um modelo com nome.',
        texto: '✍️ `/texto SUA MENSAGEM` — salva um texto na fila.',
        foto: '📷 Envie uma foto com a legenda `/foto SUA LEGENDA`. A legenda vai junto abaixo da foto.',
        conteudo: '📋 `/conteudo` — mostra os textos e fotos da fila.',
        excluirconteudo: '🗑️ `/excluirconteudo NÚMERO` — apaga um item da fila.',
        tempoapagar: '🧹 `/tempoapagar MINUTOS` — escolhe quando apagar as mensagens enviadas.',
        entra: '🔗 `/entra LINK` — mostra o convite para você abrir e entrar no grupo.',
        disparar: '🚀 `/disparar 30` — inicia a fila: envia um item agora e passa ao próximo a cada 30 minutos. Use `/disparar NOME 30` para repetir um modelo com nome.',
        intervalo: '⏱️ `/intervalo MINUTOS` — muda o intervalo enquanto a divulgação está ativa.',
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
    if (tem('listargrupos') || tem('cadastrargrupo')) passos.push('2️⃣ Confira ou adicione os grupos que vão receber.');
    if (tem('disparar')) passos.push('3️⃣ Inicie o envio com `/disparar 30`.');
    if (tem('parardisparo')) passos.push('4️⃣ Para parar, envie `/parardisparo`.');

    const secoes = [
      secaoComandos('*📝 1. Conteúdo para enviar*', [
        'texto', 'foto', 'conteudo', 'excluirconteudo'
      ]),
      secaoComandos('*👥 2. Grupos que vão receber*', [
        'listargrupos', 'cadastrargrupo', 'editargrupo', 'excluirgrupo', 'entra'
      ]),
      secaoComandos('*🚀 3. Iniciar e controlar o envio*', [
        'disparar', 'intervalo', 'parardisparo', 'tempoapagar'
      ]),
      secaoComandos('*🧩 Modelos com nome (opcional)*', [
        'criarmensagem', 'listarmensagens', 'editarmensagem', 'excluirmensagem'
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
        '*⏳ Painel em configuração*',
        'Ainda não há comandos liberados para sua conta.',
        'Peça ao administrador para liberar o acesso.'
      ]),
      '',
      '━━━━━━━━━━━━━━━━━━━━',
      '',
      '💡 `/disparar 30` usa a fila de textos e fotos. O número define os minutos entre os envios.',
      'ℹ️ Envie `/menu` ou `/ajuda` para abrir este painel novamente.',
      '📞 Se algum comando não estiver disponível, fale com o administrador.',
    ].join('\n');
  }

  // 👥 /listargrupos
  public static listarGrupos(): string {
    return AdminController.listarGrupos();
  }

  // 💬 /listarmensagens
  public static listarMensagens(): string {
    return AdminController.listarMensagens();
  }
}

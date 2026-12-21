// ==============================================
// ARQUIVO PRINCIPAL DO BOT — ATUALIZADO
// ==============================================

import { create } from '@wppconnect-team/wppconnect';
import { BOT_CONFIG } from '../config/bot.config';
import { AdminController } from '../controllers/AdminController';
import { UserController } from '../controllers/UserController';
import { MessageService } from '../services/MessageService';
import { WatermarkService } from '../services/WatermarkService';
import { ClientSessionService } from '../services/ClientSessionService';
import { ContentQueueService } from '../services/ContentQueueService';
import { activateUser, findUserByNumber, isUserActive } from '../database/memory.db';
import { createHash } from 'node:crypto';
import { runWithTenant } from '../services/TenantContext';

let administradoresPermitidos = new Set<string>();

function somenteNumero(valor: string): string {
  return valor.replace(/@(?:c\.us|lid|g\.us)$/i, '').replace(/\D/g, '');
}

async function identificarRemetente(client: any, message: any): Promise<{
  completo: string;
  numero: string;
  candidatos: string[];
}> {
  const completo = String(
    message.from ??
    message.sender?.id ??
    message.author ??
    ''
  );

  const candidatos = [
    completo,
    String(message.from ?? ''),
    String(message.author ?? ''),
    String(message.sender?.id ?? ''),
    String(message.sender?.isMe ? message.to : ''),
  ].filter(Boolean);

  if (typeof client.getPnLidEntry === 'function') {
    for (const candidato of new Set(candidatos.filter(id => /@lid$/i.test(id)))) {
      try {
        const resultado = await client.getPnLidEntry(candidato);
        const numeroTelefone = resultado?.phoneNumber?._serialized ?? resultado?.phoneNumber?.id;
        if (numeroTelefone) {
          candidatos.push(String(numeroTelefone));
          return {
            completo,
            numero: somenteNumero(String(numeroTelefone)),
            candidatos,
          };
        }
      } catch (erro) {
        console.warn(`⚠️ Não foi possível resolver o LID do remetente ${candidato}:`, erro);
      }
    }
  }

  return {
    completo,
    numero: somenteNumero(completo),
    candidatos,
  };
}

async function identidadesDoNumero(client: any, numero: string): Promise<Set<string>> {
  const numeroNormalizado = somenteNumero(numero);
  const identidades = new Set([numeroNormalizado, `${numeroNormalizado}@c.us`]);
  if (typeof client.getPnLidEntry !== 'function') return identidades;

  try {
    const resultado = await client.getPnLidEntry(`${numeroNormalizado}@c.us`);
    const valores = [
      resultado?.lid?._serialized,
      resultado?.lid?.id,
      resultado?.phoneNumber?._serialized,
      resultado?.phoneNumber?.id,
    ];

    for (const valor of valores) {
      if (typeof valor === 'string' && valor) {
        identidades.add(valor);
        identidades.add(somenteNumero(valor));
      }
    }
  } catch (erro) {
    console.warn('⚠️ Não foi possível resolver a identidade da sessão do cliente:', erro);
  }

  return identidades;
}

function identidadeCorrespondeAoNumero(
  identidade: { numero: string; candidatos: string[] },
  numero: string,
  identidades: Set<string>
): boolean {
  return identidade.numero === numero ||
    identidade.candidatos.some(candidato =>
      identidades.has(candidato) || identidades.has(somenteNumero(candidato))
    );
}

async function ehConversaDoProprioAdministrador(client: any, message: any): Promise<boolean> {
  if (message.fromMe !== true && message.sender?.isMe !== true) return false;

  const numeroAdmin = somenteNumero(BOT_CONFIG.adminNumber);
  const remetente = await identificarRemetente(client, message);
  const destinatario = await identificarRemetente(client, { from: message.to });
  const ehIdentidadeAdmin = (identidade: typeof remetente): boolean =>
    identidade.numero === numeroAdmin ||
    identidade.candidatos.some(candidato =>
      administradoresPermitidos.has(candidato) ||
      administradoresPermitidos.has(somenteNumero(candidato))
    );

  return ehIdentidadeAdmin(remetente) && ehIdentidadeAdmin(destinatario);
}

async function carregarIdentidadesDoAdministrador(client: any): Promise<void> {
  administradoresPermitidos = new Set([
    somenteNumero(BOT_CONFIG.adminNumber),
    String(BOT_CONFIG.adminNumber).replace(/@c\.us$/i, ''),
  ]);

  try {
    if (typeof client.getPnLidEntry === 'function') {
      const numeroConfigurado = String(BOT_CONFIG.adminNumber);
      const contato = numeroConfigurado.includes('@')
        ? numeroConfigurado
        : `${numeroConfigurado}@c.us`;
      const resultado = await client.getPnLidEntry(contato);

      if (resultado?.lid?._serialized) {
        administradoresPermitidos.add(somenteNumero(resultado.lid._serialized));
        administradoresPermitidos.add(String(resultado.lid._serialized));
      }
      if (resultado?.lid?.id) {
        administradoresPermitidos.add(String(resultado.lid.id));
      }
      if (resultado?.phoneNumber?._serialized) {
        administradoresPermitidos.add(somenteNumero(resultado.phoneNumber._serialized));
      }
    }
  } catch (erro) {
    console.warn('⚠️ Não foi possível resolver o LID do administrador:', erro);
  }
}

function ehAdministrador(message: any, remetente: string, candidatos: string[]): boolean {
  if (administradoresPermitidos.has(remetente)) {
    return true;
  }

  const numeroConfigurado = somenteNumero(BOT_CONFIG.adminNumber);
  if (remetente === numeroConfigurado) {
    return true;
  }

  return candidatos.some(candidato =>
    administradoresPermitidos.has(candidato) ||
    administradoresPermitidos.has(somenteNumero(candidato))
  );
}

// ==============================================
// 🧠 FUNÇÃO PRINCIPAL QUE RECEBE TODAS AS MENSAGENS
// ==============================================
async function receberMensagem(client: any, message: any): Promise<void> {
  const texto = typeof message.body === 'string' ? message.body : '';
  if (texto.startsWith('/')) {
    console.log(`📥 Comando detectado pela sessão do administrador (fromMe=${message.fromMe === true || message.sender?.isMe === true}).`);
  }

  if (
    message.broadcast === true ||
    String(message.from ?? '') === 'status@broadcast' ||
    message.isGroupMsg === true ||
    String(message.from ?? '').endsWith('@g.us')
  ) {
    return;
  }

  if (!texto.startsWith('/')) {
    return;
  }

  if (!(await ehConversaDoProprioAdministrador(client, message))) {
    console.warn('⚠️ Comando ignorado: não foi possível confirmar que foi enviado pelo administrador para o próprio chat.');
    return;
  }

  const remetenteInfo = await identificarRemetente(client, message);
  const remetenteCompleto = remetenteInfo.completo;
  const remetente = remetenteInfo.numero || remetenteCompleto.replace(/@lid$/i, '');

  console.log(`📩 MENSAGEM RECEBIDA DE: ${remetente}`);
  console.log(`💬 COMANDO: ${texto.trim().split(/\s+/, 1)[0]}`);

  // ==============================================
  // 👑 VERIFICA SE É O ADMINISTRADOR PRINCIPAL
  // ==============================================
  if (ehAdministrador(message, remetente, remetenteInfo.candidatos)) {

    if (message.body === '/menu' || message.body === '/ajuda') {
      const resposta = [
        '👑 *PAINEL DO ADMINISTRADOR*',
        '',
        'Bem-vindo! Este painel permite cadastrar usuários',
        'e grupos, criar mensagens e controlar os disparos.',
        '',
        '━━━━━━━━━━━━━━━━━━━━',
        '',
        '*👤 Usuários*',
        '',
        '➕ *Cadastrar usuário*',
        '`/cadastrarusuario NUMERO DIAS`',
        '└ Cadastra o cliente e gera uma key de uso único.',
        'Ex.: `/cadastrarusuario 5511999999999 30`',
        '',
        '🔑 *Gerar outra key*',
        '`/gerarkey NUMERO`',
        '',
        '🔄 *Renovar validade*',
        '`/renovarusuario NUMERO DIAS`',
        '',
        '📲 *Iniciar pareamento*',
        '`/parear NUMERO`',
        '└ Envia o código oficial de pareamento para esta conversa.',
        'Após conectar, o cliente envia `/key CHAVE` no chat consigo mesmo.',
        '',
        '🔓 *Liberar permissão*',
        '`/editarusuario NUMERO PERMISSAO`',
        '└ Libera um comando para o usuário.',
        'Ex.: `/editarusuario 5511999999999 listargrupos`',
        'Para liberar /entra, use PERMISSAO `entra`.',
        'Permissões de disparo: `disparar`, `intervalo`, `parardisparo`.',
        '',
        '🗑️ *Excluir usuário*',
        '`/excluirusuario NUMERO`',
        '└ Remove o cadastro e todos os acessos.',
        '',
        '📋 *Listar usuários*',
        '`/listarusuarios`',
        '└ Mostra perfis e permissões cadastradas.',
        '',
        '━━━━━━━━━━━━━━━━━━━━',
        '',
        '*👥 Grupos*',
        '',
        '➕ *Cadastrar grupo*',
        '`/cadastrargrupo NUMERO NOME`',
        '└ Adiciona um destino para os disparos.',
        'Ex.: `/cadastrargrupo 551199999999-9999 Promoções SP`',
        '',
        '✏️ *Renomear grupo*',
        '`/editargrupo NUMERO NOVONOME`',
        '└ Altera somente o nome de identificação.',
        '',
        '🗑️ *Excluir grupo*',
        '`/excluirgrupo NUMERO`',
        '└ Remove o grupo dos próximos disparos.',
        '',
        '📋 *Listar grupos*',
        '`/listargrupos`',
        '└ Mostra nome, número e status de cada grupo.',
        '',
        '━━━━━━━━━━━━━━━━━━━━',
        '',
        '*💬 Mensagens*',
        '',
        '➕ *Criar modelo*',
        '`/criarmensagem NOME CONTEUDO`',
        '└ Cria uma mensagem reutilizável.',
        'Ex.: `/criarmensagem oferta Nova promoção disponível!`',
        '',
        '✏️ *Editar modelo*',
        '`/editarmensagem NOME NOVOCONTEUDO`',
        '└ Substitui todo o texto do modelo informado.',
        '',
        '🗑️ *Excluir modelo*',
        '`/excluirmensagem NOME`',
        '└ Remove o modelo permanentemente.',
        '',
        '📋 *Listar modelos*',
        '`/listarmensagens`',
        '└ Exibe os nomes e conteúdos cadastrados.',
        '',
        '━━━━━━━━━━━━━━━━━━━━',
        '',
        '*🚀 Disparo automático*',
        '',
        '▶️ *Iniciar disparo*',
        '`/disparar NOME INTERVALO`',
        '└ Envia o modelo para todos os grupos ativos.',
        'Ex.: `/disparar oferta 30`',
        '',
        '⏹️ *Parar disparo*',
        '`/parardisparo`',
        '└ Interrompe o envio automático imediatamente.',
        '',
        '⏱️ *Alterar intervalo*',
        '`/intervalo MINUTOS`',
        '└ Define a espera entre ciclos de disparo.',
        'Ex.: `/intervalo 15`',
        '',
        '🗑️ *Alterar exclusão*',
        '`/tempoapagar MINUTOS`',
        '└ Define quanto tempo uma mensagem permanece',
        'no grupo antes de ser apagada.',
        '',
        '━━━━━━━━━━━━━━━━━━━━',
        '*🔗 Assinatura do WhatsApp*',
        '',
        '`/marcaagua ativar`',
        '└ Acrescenta o link do administrador ao final',
        'de cada disparo para grupos.',
        '',
        '`/marcaagua desativar`',
        '└ Para de incluir o link nos próximos disparos.',
        '',
        '`/marcaagua status`',
        '└ Consulta se a assinatura está ativa.',
        '',
        '*🔄 Reiniciar bot*',
        '`/reiniciar`',
        '└ Reinicia o processo; a hospedagem precisa ter reinício automático ativo.',
        '',
        'A configuração fica salva mesmo após reiniciar.',
        '',
        '━━━━━━━━━━━━━━━━━━━━',
        'ℹ️ Use apenas números no campo MINUTOS.',
        '🔎 Use /listargrupos e /listarmensagens',
        'para confirmar os dados antes de disparar.'
      ].join('\n');
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    if (message.body.trim().toLowerCase() === '/reiniciar') {
      await client.sendText(
        remetenteCompleto,
        '🔄 Reiniciando o bot. A hospedagem iniciará o processo novamente em instantes.'
      );
      console.log('🔄 Reinício solicitado pelo administrador.');
      await new Promise(resolve => setTimeout(resolve, 1500));
      process.exit(0);
    }

    if (/^\/marcaagua(?:\s|$)/i.test(message.body)) {
      const acao = message.body.trim().split(/\s+/)[1] ?? '';
      const resposta = await AdminController.configurarMarcaDagua(acao);
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 🧑‍💼 /cadastrarusuario NUMERO
    if (message.body.startsWith('/cadastrarusuario ')) {
      const partes = message.body.trim().split(/\s+/);
      const resposta = AdminController.cadastrarUsuario(
        partes[1] ?? '',
        Number.parseInt(partes[2] ?? '', 10)
      );
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    if (message.body.startsWith('/gerarkey ')) {
      const numero = message.body.trim().split(/\s+/)[1] ?? '';
      await client.sendText(remetenteCompleto, AdminController.gerarKey(numero));
      return;
    }

    if (message.body.startsWith('/renovarusuario ')) {
      const partes = message.body.trim().split(/\s+/);
      const resposta = AdminController.renovarUsuario(
        partes[1] ?? '',
        Number.parseInt(partes[2] ?? '', 10)
      );
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    if (message.body.startsWith('/parear ')) {
      const numero = message.body.trim().split(/\s+/)[1] ?? '';
      const resposta = await ClientSessionService.parear(numero, client, remetenteCompleto);
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // ✏️ /editarusuario NUMERO PERMISSAO
    if (message.body.startsWith('/editarusuario ')) {
      const partes = message.body.replace('/editarusuario ', '').split(' ');
      const resposta = AdminController.editarUsuario(partes[0], partes[1]);
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 🗑️ /excluirusuario NUMERO
    if (message.body.startsWith('/excluirusuario ')) {
      const partes = message.body.replace('/excluirusuario ', '').split(' ');
      const resposta = AdminController.excluirUsuario(partes[0]);
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 📋 /listarusuarios
    if (message.body === '/listarusuarios') {
      const resposta = AdminController.listarUsuarios();
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 👥 /cadastrargrupo NUMERO NOME
    if (message.body.startsWith('/cadastrargrupo ')) {
      const partes = message.body.replace('/cadastrargrupo ', '').split(' ');
      const numeroGrupo = partes[0];
      const nomeGrupo = partes.slice(1).join(' ');
      const resposta = AdminController.cadastrarGrupo(numeroGrupo, nomeGrupo);
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // ✏️ /editargrupo NUMERO NOVONOME
    if (message.body.startsWith('/editargrupo ')) {
      const partes = message.body.replace('/editargrupo ', '').split(' ');
      const numeroGrupo = partes[0];
      const novoNome = partes.slice(1).join(' ');
      const resposta = AdminController.editarGrupo(numeroGrupo, novoNome);
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 🗑️ /excluirgrupo NUMERO
    if (message.body.startsWith('/excluirgrupo ')) {
      const partes = message.body.replace('/excluirgrupo ', '').split(' ');
      const resposta = AdminController.excluirGrupo(partes[0]);
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 📋 /listargrupos
    if (message.body === '/listargrupos') {
      const resposta = AdminController.listarGrupos();
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 💬 /criarmensagem NOME CONTEUDO
    if (message.body.startsWith('/criarmensagem ')) {
      const partes = message.body.replace('/criarmensagem ', '').split(' ');
      const nome = partes[0];
      const conteudo = partes.slice(1).join(' ');
      const resposta = AdminController.criarMensagem(nome, conteudo);
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // ✏️ /editarmensagem NOME NOVOCONTEUDO
    if (message.body.startsWith('/editarmensagem ')) {
      const partes = message.body.replace('/editarmensagem ', '').split(' ');
      const nome = partes[0];
      const novoConteudo = partes.slice(1).join(' ');
      const resposta = AdminController.editarMensagem(nome, novoConteudo);
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 🗑️ /excluirmensagem NOME
    if (message.body.startsWith('/excluirmensagem ')) {
      const partes = message.body.replace('/excluirmensagem ', '').split(' ');
      const resposta = AdminController.excluirMensagem(partes[0]);
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 📋 /listarmensagens
    if (message.body === '/listarmensagens') {
      const resposta = AdminController.listarMensagens();
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 🚀 /disparar NOME INTERVALO
    if (message.body.startsWith('/disparar ')) {
      const partes = message.body.replace('/disparar ', '').split(' ');
      const nomeModelo = partes[0];
      const intervalo = parseInt(partes[1]);
      const resposta = await AdminController.disparar(nomeModelo, intervalo);
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // ⏹️ /parardisparo
    if (message.body === '/parardisparo') {
      const resposta = AdminController.pararDisparo();
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // ⏱️ /intervalo MINUTOS
    if (message.body.startsWith('/intervalo ')) {
      const partes = message.body.replace('/intervalo ', '').split(' ');
      const minutos = parseInt(partes[0]);
      const resposta = AdminController.definirIntervalo(minutos);
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 🗑️ /tempoapagar MINUTOS
    if (message.body.startsWith('/tempoapagar ')) {
      const partes = message.body.replace('/tempoapagar ', '').split(' ');
      const minutos = parseInt(partes[0]);
      const resposta = AdminController.definirTempoApagar(minutos);
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    await client.sendText(
      remetenteCompleto,
      '❓ Comando não reconhecido. Envie /menu ou /ajuda para ver os comandos disponíveis.'
    );
    return;
  }

  // ==============================================
  // 👤 VERIFICA SE É UM CLIENTE CADASTRADO
  // ==============================================
  const cliente = findUserByNumber(remetente) ??
    remetenteInfo.candidatos
      .map(candidato => findUserByNumber(somenteNumero(candidato)))
      .find(usuario => usuario !== undefined);
  if (cliente) {
    await client.sendText(
      remetenteCompleto,
      '📲 Seu painel deve ser usado dentro da sessão WhatsApp pareada para seu número. Peça ao administrador para iniciar /parear e, após conectar, envie /key SUA-KEY no chat consigo mesmo.'
    );
    return;
  }

  // ==============================================
  // ❌ SE NÃO FOR ADM E NÃO FOR CLIENTE CADASTRADO
  // ==============================================
  console.log(`❌ USUÁRIO NÃO AUTORIZADO: ${remetente}`);
  await client.sendText(
    remetenteCompleto,
    `🔒 Não encontrei um cadastro para o número ${remetente}. Peça ao administrador para conferir ou cadastrar esse número com o código do país.`
  );
}

async function processarComandoCliente(client: any, message: any, numeroCliente: string): Promise<void> {
  const destino = String(message.from ?? message.chatId ?? `${numeroCliente}@c.us`);
  const texto = String(message.body ?? '').trim();
  const user = findUserByNumber(numeroCliente);
  if (!user) {
    await client.sendText(destino, '🔒 Cadastro de cliente não encontrado. Fale com o administrador.');
    return;
  }

  if (/^\/key(?:\s|$)/i.test(texto)) {
    const chave = texto.split(/\s+/)[1] ?? '';
    if (!chave) {
      await client.sendText(destino, '🔑 Envie a key de ativação: /key SUA-KEY');
      return;
    }

    if (!user.expirationDate || user.expirationDate.getTime() <= Date.now()) {
      await client.sendText(destino, '⏰ Seu cadastro está vencido. Peça ao administrador para renovar a validade.');
      return;
    }

    const ativado = activateUser(
      numeroCliente,
      createHash('sha256').update(chave.toUpperCase()).digest('hex')
    );
    await client.sendText(
      destino,
      ativado
        ? '✅ *Ativação concluída!*\n\nSua key foi usada e removida. Envie /menu para abrir o painel.'
        : '❌ Key inválida, expirada ou já utilizada. Peça uma nova key ao administrador.'
    );
    return;
  }

  if (!isUserActive(numeroCliente)) {
    const expirado = user.expirationDate && user.expirationDate.getTime() <= Date.now();
    await client.sendText(
      destino,
      expirado
        ? '⏰ Sua validade expirou. Os comandos e disparos estão suspensos até a renovação.'
        : '🔐 Conta ainda não ativada. Após parear, envie /key SUA-KEY neste chat privado.'
    );
    return;
  }

  const permissoesPorComando: Record<string, string> = {
    '/listargrupos': 'listargrupos',
    '/listarmensagens': 'listarmensagens',
    '/texto': 'texto',
    '/foto': 'foto',
    '/conteudo': 'conteudo',
    '/excluirconteudo': 'excluirconteudo',
    '/entra': 'entra',
    '/cadastrargrupo': 'cadastrargrupo',
    '/editargrupo': 'editargrupo',
    '/excluirgrupo': 'excluirgrupo',
    '/criarmensagem': 'criarmensagem',
    '/editarmensagem': 'editarmensagem',
    '/excluirmensagem': 'excluirmensagem',
    '/tempoapagar': 'tempoapagar',
    '/disparar': 'disparar',
    '/parardisparo': 'parardisparo',
    '/intervalo': 'intervalo',
  };
  const comando = texto.split(/\s+/, 1)[0]?.toLowerCase() ?? '';
  const permissaoNecessaria = permissoesPorComando[comando];
  if (permissaoNecessaria && !user.permissions.includes(permissaoNecessaria)) {
    await client.sendText(
      destino,
      `🔒 Você não tem permissão para /${permissaoNecessaria}. Peça ao administrador para liberar essa função.`
    );
    return;
  }

  if (texto === '/menu' || texto === '/ajuda') {
    await client.sendText(destino, UserController.menu(numeroCliente));
    return;
  }
  if (texto === '/listargrupos') {
    await client.sendText(destino, UserController.listarGrupos());
    return;
  }
  if (texto === '/listarmensagens') {
    await client.sendText(destino, UserController.listarMensagens());
    return;
  }
  if (/^\/texto(?:\s|$)/i.test(texto)) {
    const conteudo = texto.replace(/^\/texto(?:\s|$)/i, '').trim();
    await client.sendText(destino, ContentQueueService.adicionarTexto(conteudo));
    return;
  }
  if (/^\/foto(?:\s|$)/i.test(texto)) {
    const legenda = texto.replace(/^\/foto(?:\s|$)/i, '').trim();
    try {
      await client.sendText(
        destino,
        await ContentQueueService.adicionarFoto(client, message, legenda)
      );
    } catch (erro) {
      console.error('❌ Não foi possível salvar a foto enviada pelo cliente:', erro);
      await client.sendText(destino, '❌ Não consegui salvar essa foto. Tente enviá-la novamente como JPG, PNG ou WEBP.');
    }
    return;
  }
  if (texto.toLowerCase() === '/conteudo') {
    await client.sendText(destino, ContentQueueService.listar());
    return;
  }
  if (/^\/excluirconteudo(?:\s|$)/i.test(texto)) {
    const indice = Number.parseInt(texto.split(/\s+/)[1] ?? '', 10);
    await client.sendText(destino, ContentQueueService.excluir(indice));
    return;
  }
  if (/^\/entra(?:\s|$)/i.test(texto)) {
    await client.sendText(destino, UserController.entrarEmGrupos(texto));
    return;
  }
  if (/^\/cadastrargrupo(?:\s|$)/i.test(texto)) {
    const partes = texto.split(/\s+/);
    await client.sendText(
      destino,
      AdminController.cadastrarGrupo(partes[1] ?? '', partes.slice(2).join(' '))
    );
    return;
  }
  if (/^\/editargrupo(?:\s|$)/i.test(texto)) {
    const partes = texto.split(/\s+/);
    await client.sendText(
      destino,
      AdminController.editarGrupo(partes[1] ?? '', partes.slice(2).join(' '))
    );
    return;
  }
  if (/^\/excluirgrupo(?:\s|$)/i.test(texto)) {
    const numero = texto.split(/\s+/)[1] ?? '';
    await client.sendText(destino, AdminController.excluirGrupo(numero));
    return;
  }
  if (/^\/criarmensagem(?:\s|$)/i.test(texto)) {
    const partes = texto.split(/\s+/);
    await client.sendText(
      destino,
      AdminController.criarMensagem(partes[1] ?? '', partes.slice(2).join(' '))
    );
    return;
  }
  if (/^\/editarmensagem(?:\s|$)/i.test(texto)) {
    const partes = texto.split(/\s+/);
    await client.sendText(
      destino,
      AdminController.editarMensagem(partes[1] ?? '', partes.slice(2).join(' '))
    );
    return;
  }
  if (/^\/excluirmensagem(?:\s|$)/i.test(texto)) {
    const nome = texto.split(/\s+/)[1] ?? '';
    await client.sendText(destino, AdminController.excluirMensagem(nome));
    return;
  }
  if (/^\/tempoapagar(?:\s|$)/i.test(texto)) {
    const minutos = Number.parseInt(texto.split(/\s+/)[1] ?? '', 10);
    await client.sendText(destino, AdminController.definirTempoApagar(minutos));
    return;
  }
  if (/^\/disparar(?:\s|$)/i.test(texto)) {
    const partes = texto.split(/\s+/);
    if (partes.length === 2) {
      await client.sendText(
        destino,
        await AdminController.dispararFila(Number.parseInt(partes[1] ?? '', 10))
      );
      return;
    }
    if (partes.length < 3) {
      await client.sendText(destino, 'Uso da fila: /disparar INTERVALO. Para um modelo nomeado: /disparar NOME INTERVALO.');
      return;
    }
    await client.sendText(
      destino,
      await AdminController.disparar(partes[1] ?? '', Number.parseInt(partes[2] ?? '', 10))
    );
    return;
  }
  if (texto === '/parardisparo') {
    await client.sendText(destino, AdminController.pararDisparo());
    return;
  }
  if (/^\/intervalo(?:\s|$)/i.test(texto)) {
    const minutos = Number.parseInt(texto.split(/\s+/)[1] ?? '', 10);
    await client.sendText(destino, AdminController.definirIntervalo(minutos));
    return;
  }

  await client.sendText(destino, '❓ Comando não reconhecido. Envie /menu ou /ajuda para abrir o painel.');
}

async function receberMensagemCliente(client: any, message: any, numeroCliente: string): Promise<void> {
  const body = typeof message.body === 'string' ? message.body : '';
  const caption = typeof message.caption === 'string' ? message.caption : '';
  const texto = body.startsWith('/') ? body : caption.startsWith('/') ? caption : body || caption;
  if (texto.startsWith('/')) {
    console.log(`📥 Comando detectado pela sessão do cliente (fromMe=${message.fromMe === true || message.sender?.isMe === true}).`);
  }

  if (
    message.broadcast === true ||
    String(message.from ?? '') === 'status@broadcast' ||
    message.isGroupMsg === true ||
    String(message.from ?? '').endsWith('@g.us')
  ) return;
  if (!texto.startsWith('/')) return;

  if (message.fromMe !== true && message.sender?.isMe !== true) {
    console.warn('⚠️ Comando do cliente ignorado: o WhatsApp não marcou a mensagem como enviada pela própria conta.');
    return;
  }

  const remetente = await identificarRemetente(client, message);
  const destinatario = await identificarRemetente(client, { from: message.to });
  const identidades = await identidadesDoNumero(client, numeroCliente);
  if (
    !identidadeCorrespondeAoNumero(remetente, numeroCliente, identidades) ||
    !identidadeCorrespondeAoNumero(destinatario, numeroCliente, identidades)
  ) {
    console.warn('⚠️ Comando do cliente ignorado: remetente ou chat não corresponde à conta pareada.');
    return;
  }

  console.log(`✅ Comando do cliente validado: ${texto.trim().split(/\s+/, 1)[0]}`);
  const mensagemComando = texto === body ? message : { ...message, body: texto };
  await runWithTenant(numeroCliente, () =>
    processarComandoCliente(client, mensagemComando, numeroCliente)
  );
}

// ==============================================
// 🚀 INICIALIZAÇÃO DO WPPCONNECT
// ==============================================
async function iniciarBot(): Promise<void> {
  await WatermarkService.carregar();
  console.log('🔐 Aguardando autenticação pelo código de pareamento...');

  const client = await create({
    phoneNumber: BOT_CONFIG.adminNumber,
    session: 'admin-sessao-pareamento',
    headless: true,
    puppeteerOptions: {
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage'
      ]
    },
    logQR: true,
    autoClose: 0,
    waitForLogin: true,
    catchLinkCode: (code) => {
      console.log('\n========================================');
      console.log('📱 CÓDIGO DE PAREAMENTO');
      console.log('Digite este código em Aparelhos conectados no WhatsApp:');
      console.log('========================================');
      console.log(`\x1b[1;30;103m   ${code}   \x1b[0m`);
    }
  });

  console.log('✅ BOT CONECTADO COM SUCESSO!');
  await carregarIdentidadesDoAdministrador(client);

  // 🤖 PASSA O CLIENTE REAL PARA O MESSAGE SERVICE!
  MessageService.setClient(client);
  ClientSessionService.setMessageHandler(receberMensagemCliente);
  ClientSessionService.restaurarSessoes(client);

  // Permite que o administrador envie comandos no chat consigo mesmo.
  client.onAnyMessage(async (message: any) => {
    await receberMensagem(client, message);
  });
}

iniciarBot().catch((erro) => {
  console.error('❌ ERRO AO INICIAR O BOT:', erro);
});

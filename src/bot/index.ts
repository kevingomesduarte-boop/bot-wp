import * as fsCliente from 'node:fs';

function mencionarLigado(numero: string): boolean {
  try {
    return JSON.parse(fsCliente.readFileSync('data/mencionar-' + numero.replace(/\D/g, '') + '.json', 'utf8')).ativo === true;
  } catch {
    return false;
  }
}
// ==============================================
// ARQUIVO PRINCIPAL DO BOT — ATUALIZADO
// ==============================================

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
import { WhatsAppSession } from '../services/WhatsAppSessionService';

let administradoresPermitidos = new Set<string>();

const FOTO_COMMAND_REGEX = /^\/foto(?=\b|$)/i;
const FOTO_COMMAND_PREFIX_REGEX = /^\/foto[\s,:;.*/-]*/i;

function legendaDaImagem(message: any): string {
  const caption = typeof message.caption === 'string'
    ? message.caption
    : typeof message._data?.caption === 'string'
      ? message._data.caption
      : typeof message.body === 'string'
        ? message.body
        : '';
  const texto = caption.trim();
  return FOTO_COMMAND_REGEX.test(texto)
    ? texto.replace(FOTO_COMMAND_PREFIX_REGEX, '').trim()
    : texto;
}

async function processarFoto(
  client: any,
  message: any,
  tenantId: string,
  legenda: string,
  usarPedidoPendente = false
): Promise<string> {
  return runWithTenant(tenantId, async () => {
    const ehAnexoDeImagem = ContentQueueService.isImageAttachment(message);
    if (!ehAnexoDeImagem && !usarPedidoPendente) {
      return ContentQueueService.solicitarFoto(legenda);
    }

    const temPedidoPendente = ContentQueueService.temFotoPendente();
    if (!ehAnexoDeImagem && !temPedidoPendente) {
      return ContentQueueService.solicitarFoto(legenda);
    }

    const resultado = temPedidoPendente
      ? await ContentQueueService.adicionarFotoPendente(
          client,
          message,
          legendaDaImagem(message) || legenda
        )
      : await ContentQueueService.adicionarFoto(
          client,
          message,
          legenda || legendaDaImagem(message)
        );
    return resultado.message;
  });
}

function somenteNumero(valor: string): string {
  return valor.replace(/@(?:c\.us|lid|g\.us)$/i, '').replace(/\D/g, '');
}

interface IdentidadeRemetente {
  completo: string;
  numero: string;
  candidatos: string[];
}

async function identificarRemetente(client: any, message: any): Promise<IdentidadeRemetente> {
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

  if (candidatos.some(candidato =>
    administradoresPermitidos.has(candidato) ||
    administradoresPermitidos.has(somenteNumero(candidato))
  )) {
    return {
      completo,
      numero: somenteNumero(BOT_CONFIG.adminNumber),
      candidatos,
    };
  }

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
  const semNono = (n: string) => n.replace(/^(55\d{2})9(\d{8})$/, "$1$2");
  if (semNono(identidade.numero) === semNono(numero)) return true;
  return identidade.numero === numero ||
    identidade.candidatos.some(candidato =>
      identidades.has(candidato) || identidades.has(somenteNumero(candidato))
    );
}

async function ehConversaDoProprioAdministrador(
  client: any,
  message: any,
  remetente: IdentidadeRemetente
): Promise<boolean> {
  if (message.fromMe !== true && message.sender?.isMe !== true) return false;

  const remetenteDaSessao = String(message.sender?.id ?? '');
  const destino = String(message.to ?? '');
  if (remetenteDaSessao && destino && remetenteDaSessao === destino) {
    return true;
  }

  const numeroAdmin = somenteNumero(BOT_CONFIG.adminNumber);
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
  // Aceita o número do ADM com ou sem o 9º dígito
  const semNono = (n: string) => n.replace(/^(55\d{2})9(\d{8})$/, '$1$2');
  if (semNono(remetente) === semNono(numeroConfigurado)) {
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
  const body = typeof message.body === 'string' ? message.body : '';
  const caption = typeof message.caption === 'string'
    ? message.caption
    : typeof message._data?.caption === 'string'
      ? message._data.caption
      : '';
  const texto = body.trim().startsWith('/')
    ? body
    : caption.trim().startsWith('/')
      ? caption
      : body || caption;
  if (texto.startsWith('/')) {
    console.log(`📥 Comando detectado pela sessão do administrador (fromMe=${message.fromMe === true || message.sender?.isMe === true}).`);
  }

  const fotoPendente = ContentQueueService.isImageAttachment(message) &&
    runWithTenant(BOT_CONFIG.adminNumber, () => ContentQueueService.temFotoPendente());
  if (
    message.broadcast === true ||
    String(message.from ?? '') === 'status@broadcast' ||
    message.isGroupMsg === true ||
    String(message.from ?? '').endsWith('@g.us')
  ) {
    return;
  }

  if (!texto.startsWith('/') && !fotoPendente) {
    return;
  }

  if (message.fromMe !== true && message.sender?.isMe !== true) return;

  const remetenteInfo = await identificarRemetente(client, message);
  if (!(await ehConversaDoProprioAdministrador(client, message, remetenteInfo))) {
    console.warn('⚠️ Comando ignorado: não foi possível confirmar que foi enviado pelo administrador para o próprio chat.');
    return;
  }

  const remetenteCompleto = remetenteInfo.completo;
  const remetente = remetenteInfo.numero || remetenteCompleto.replace(/@lid$/i, '');

  console.log(`📩 MENSAGEM RECEBIDA DE: ${remetente}`);
  console.log(`💬 COMANDO: ${texto.trim().split(/\s+/, 1)[0]}`);

  // ==============================================
  // 👑 VERIFICA SE É O ADMINISTRADOR PRINCIPAL
  // ==============================================
  if (ehAdministrador(message, remetente, remetenteInfo.candidatos)) {

    if (fotoPendente) {
      const mensagemNova = runWithTenant(
        BOT_CONFIG.adminNumber,
        () => ContentQueueService.claimPendingPhotoMessage(message)
      );
      if (!mensagemNova) return;

      try {
        const resposta = await processarFoto(
          client,
          message,
          BOT_CONFIG.adminNumber,
          '',
          true
        );
        await client.sendText(remetenteCompleto, resposta);
      } catch (erro) {
        console.error('❌ Não foi possível salvar a imagem enviada pelo administrador:', erro);
        await client.sendText(remetenteCompleto, '❌ Não consegui salvar a imagem. Se o pedido expirou, envie /foto novamente e tente outra vez.');
      }
      return;
    }

    if (FOTO_COMMAND_REGEX.test(texto)) {
      const legenda = texto.replace(FOTO_COMMAND_PREFIX_REGEX, '').trim();
      try {
        const resposta = await processarFoto(client, message, BOT_CONFIG.adminNumber, legenda);
        await client.sendText(remetenteCompleto, resposta);
      } catch (erro) {
        console.error('❌ Não foi possível processar o pedido de foto do administrador:', erro);
        await client.sendText(remetenteCompleto, '❌ Não consegui processar o pedido de foto. Envie /foto novamente e tente outra vez.');
      }
      return;
    }

    if (/^\/legenda(?:\s|$)/i.test(texto)) {
      const legenda = texto.replace(/^\/legenda(?:\s|$)/i, '').trim();
      try {
        const resposta = runWithTenant(BOT_CONFIG.adminNumber, () =>
          ContentQueueService.adicionarLegendaUltimaFoto(legenda)
        );
        await client.sendText(remetenteCompleto, resposta);
      } catch (erro) {
        console.error('❌ Não foi possível atualizar a legenda da última foto do administrador:', erro);
        await client.sendText(remetenteCompleto, '❌ Não consegui atualizar a legenda da foto. Tente novamente.');
      }
      return;
    }

    if (message.body === '/menu' || message.body === '/ajuda') {
      const resposta = [
        '╔══════════════════╗',
        '   👑 *PAINEL DO ADM*',
        '╚══════════════════╝',
        '',
        '┏━━ 👤 *CLIENTES*',
        '',
        '➕ */cadastrarusuario* NÚMERO DIAS',
        '📲 */parear* NÚMERO',
        '🔑 */gerarkey* NÚMERO',
        '🔄 */renovarusuario* NÚMERO DIAS',
        '🔓 */editarusuario* NÚMERO PERMISSÃO',
        '🗑️ */excluirusuario* NÚMERO',
        '📋 */listarusuarios*',
        '',
        '┏━━ 👥 *GRUPOS*',
        '',
        '🔎 */buscagrupo*\n     No painel do cliente',
        '📋 */listargrupos*\n     Nome, número e status',
        '',
        '┏━━ 🚀 *ENVIO*',
        '',
        '🧪 */disparar*\n     Envia 1 vez para os grupos',
        '▶️ */iniciardisparo*\n     Liga o envio automático',
        '⏹️ */parardisparo*\n     Desliga o envio',
        '⏱️ */tempo* MINUTOS\n     Intervalo entre os envios',
        '🧹 */apagarmensagem* MINUTOS\n     Limpa a conversa no seu celular',
        '',
        '┏━━ ⚙️ *SISTEMA*',
        '',
        '🔗 */marcaagua* ativar | desativar | status',
        '♻️ */reiniciar*',
        '',
        '━━━━━━━━━━━━━━━━━━━━',
        '💡 Use o número com 55 e DDD',
        'Ex.: */cadastrarusuario* 5592999999999 30'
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

    // ✏️ /editarusuario NUMERO PERMISSÃO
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

    // 📋 /listargrupos
    if (message.body === '/listargrupos') {
      const resposta = AdminController.listarGrupos();
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 🧪 /disparar
    if (/^\/disparar(?:\s|$)/i.test(message.body)) {
      const resposta = message.body.trim().toLowerCase() === '/disparar'
        ? await AdminController.testarDisparo()
        : 'Uso: /disparar. Envia o primeiro item da fila uma vez para cada grupo ativo.';
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 🚀 /iniciardisparo
    if (/^\/iniciardisparo(?:\s|$)/i.test(message.body)) {
      const resposta = message.body.trim().toLowerCase() === '/iniciardisparo'
        ? await AdminController.iniciarDisparo()
        : 'Uso: /iniciardisparo. O comando inicia a fila de conteúdo.';
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // ⏹️ /parardisparo
    if (message.body === '/parardisparo') {
      const resposta = AdminController.pararDisparo();
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // ⏱️ /tempo MINUTOS
    if (/^\/tempo(?:\s|$)/i.test(message.body)) {
      const partes = message.body.trim().split(/\s+/);
      const resposta = AdminController.definirTempo(Number.parseInt(partes[1] ?? '', 10));
      await client.sendText(remetenteCompleto, resposta);
      return;
    }

    // 🧹 /apagarmensagem MINUTOS
    if (/^\/apagarmensagem(?:\s|$)/i.test(message.body)) {
      const partes = message.body.trim().split(/\s+/);
      const minutos = Number.parseInt(partes[1] ?? '', 10);
      const resposta = AdminController.definirPrazoApagarMensagem(minutos);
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
    '/texto': 'texto',
    '/foto': 'foto',
    '/legenda': 'foto',
    '/conteudo': 'conteudo',
    '/excluirconteudo': 'excluirconteudo',
    '/entra': 'entra',
    '/buscagrupo': 'buscagrupo',
    '/confirmagrupos': 'confirmagrupos',
    '/removergruposinativos': 'removergruposinativos',
    '/limparconversas': 'apagarmensagem',
    '/status': 'disparar',
    '/statusfoto': 'disparar',
    '/limpargrupos': 'removergruposinativos',
    '/confirmarlimpeza': 'removergruposinativos',
    '/disparar': 'disparar',
    '/iniciardisparo': 'iniciardisparo',
    '/parardisparo': 'parardisparo',
    '/tempo': 'tempo',
    '/apagarmensagem': 'apagarmensagem',
    '/excluirmensagem': 'apagarmensagem',
  };
  const comando = (texto.split(/\s+/, 1)[0]?.toLowerCase() ?? '').replace(/[,:;.]+$/, '');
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
  if (/^\/texto(?:\s|$)/i.test(texto)) {
    const conteudo = texto.replace(/^\/texto(?:\s|$)/i, '').trim();
    await client.sendText(destino, ContentQueueService.adicionarTexto(conteudo));
    return;
  }
  if (FOTO_COMMAND_REGEX.test(texto)) {
    const legenda = texto.replace(FOTO_COMMAND_PREFIX_REGEX, '').trim();
    try {
      await client.sendText(
        destino,
        await processarFoto(
          client,
          message,
          numeroCliente,
          legenda,
          message._uploadFotoPendente === true
        )
      );
    } catch (erro) {
      console.error('❌ Não foi possível processar o pedido de foto do cliente:', erro);
      await client.sendText(destino, '❌ Não consegui processar o pedido de foto. Envie /foto novamente e tente outra vez.');
    }
    return;
  }
  if (/^\/legenda(?:\s|$)/i.test(texto)) {
    const legenda = texto.replace(/^\/legenda(?:\s|$)/i, '').trim();
    try {
      await client.sendText(destino, ContentQueueService.adicionarLegendaUltimaFoto(legenda));
    } catch (erro) {
      console.error('❌ Não foi possível atualizar a legenda da última foto do cliente:', erro);
      await client.sendText(destino, '❌ Não consegui atualizar a legenda da foto. Tente novamente.');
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
  if (texto.toLowerCase() === '/buscagrupo') {
    await client.sendText(destino, await AdminController.buscarGrupos(client));
    return;
  }
  if (texto.toLowerCase() === '/confirmagrupos') {
    await client.sendText(destino, await AdminController.confirmarGrupos(client));
    return;
  }
  if (/^\/statusfoto(?:\s|$)/i.test(texto)) {
    if (message.type !== 'image') {
      await client.sendText(destino, '🖼️ Envie a foto e escreva /statusfoto na legenda.');
      return;
    }
    try {
      const legenda = texto.replace(/^\/statusfoto/i, '').trim();
      await client.sendText(destino, await client.statusImagem(message, legenda));
    } catch (erro) {
      console.error('❌ Erro no statusfoto:', erro);
      await client.sendText(destino, '❌ Não consegui publicar a foto. Veja o log.');
    }
    return;
  }
  if (/^\/status(?:\s|$)/i.test(texto)) {
    const resto = texto.slice(7).trim();
    const tipo = resto.split(/\s+/, 1)[0]?.toLowerCase() ?? '';
    const mensagem = resto.slice(tipo.length).trim();
    try {
      let resposta = [
        '📸 *COMANDOS DE STATUS*', '',
        '*/status texto* MENSAGEM', '*/status foto* (última foto salva)', '*/status apagar*'
      ].join('\n');
      if (tipo === 'texto' && mensagem) resposta = await client.statusTexto(mensagem);
      if (tipo === 'apagar') resposta = await client.apagarStatus();
      if (tipo === 'foto') {
        const foto = ContentQueueService.ultimaFoto();
        resposta = foto
          ? await client.statusFoto(ContentQueueService.caminhoDaMidia(foto.mediaFile), foto.content)
          : '❌ Salve uma foto primeiro com /foto.';
      }
      await client.sendText(destino, resposta);
    } catch (erro) {
      console.error('❌ Erro no status:', erro);
      await client.sendText(destino, '❌ Não consegui publicar o status. Veja o log.');
    }
    return;
  }
  if (texto.toLowerCase() === '/limparconversas') {
    await client.sendText(destino, await client.limparConversas());
    return;
  }
  if (/^\/mencionar(?:\s|$)/i.test(texto)) {
    const acao = texto.trim().split(/\s+/)[1]?.toLowerCase() ?? '';
    if (acao === 'ativar' || acao === 'desativar') {
      fsCliente.mkdirSync('data', { recursive: true });
      fsCliente.writeFileSync('data/mencionar-' + numeroCliente.replace(/\D/g, '') + '.json',
        JSON.stringify({ ativo: acao === 'ativar' }));
    }
    await client.sendText(destino,
      (mencionarLigado(numeroCliente) ? '✅ /mencionar está ATIVADO.' : '⛔ /mencionar está DESATIVADO.') +
      '\nUse: /mencionar ativar | desativar');
    return;
  }
  if (texto.toLowerCase() === '/limpargrupos') {
    await client.sendText(destino, await client.listarGruposFechados());
    return;
  }
  if (texto.toLowerCase() === '/confirmarlimpeza') {
    await client.sendText(destino, await client.sairDosListados());
    await client.sendText(destino, await AdminController.removerGruposInativos(client));
    return;
  }
  if (texto.toLowerCase() === '/removergruposinativos') {
    await client.sendText(destino, await AdminController.removerGruposInativos(client));
    return;
  }
  if (/^\/(?:apagar|excluir)mensagem(?:\s|$)/i.test(texto)) {
    const minutos = Number(texto.trim().split(/\s+/)[1] ?? NaN);
    await client.sendText(destino, client.definirLimpezaAutomatica(minutos));
    return;
  }
  if (/^\/apagarmensagem(?:\s|$)/i.test(texto)) {
    const minutos = Number.parseInt(texto.split(/\s+/)[1] ?? '', 10);
    await client.sendText(destino, AdminController.definirPrazoApagarMensagem(minutos));
    return;
  }
  if (/^\/disparar(?:\s|$)/i.test(texto)) {
    const resposta = texto.trim().toLowerCase() === '/disparar'
      ? await AdminController.testarDisparo()
      : 'Uso: /disparar. Envia o primeiro item da fila uma vez para cada grupo ativo.';
    await client.sendText(destino, resposta);
    return;
  }
  if (/^\/iniciardisparo(?:\s|$)/i.test(texto)) {
    const resposta = texto.trim().toLowerCase() === '/iniciardisparo'
      ? await AdminController.iniciarDisparo()
      : 'Uso: /iniciardisparo. O comando inicia a fila de conteúdo.';
    await client.sendText(destino, resposta);
    return;
  }
  if (texto === '/parardisparo') {
    await client.sendText(destino, AdminController.pararDisparo());
    return;
  }
  if (/^\/tempo(?:\s|$)/i.test(texto)) {
    const minutos = Number.parseInt(texto.split(/\s+/)[1] ?? '', 10);
    await client.sendText(destino, AdminController.definirTempo(minutos));
    return;
  }

  await client.sendText(destino, '❓ Comando não reconhecido. Envie /menu ou /ajuda para abrir o painel.');
}

async function receberMensagemCliente(client: any, message: any, numeroCliente: string): Promise<void> {
  const body = typeof message.body === 'string' ? message.body : '';
  const caption = typeof message.caption === 'string'
    ? message.caption
    : typeof message._data?.caption === 'string'
      ? message._data.caption
      : '';
  const texto = body.trim().startsWith('/')
    ? body
    : caption.trim().startsWith('/')
      ? caption
      : body || caption;
  if (texto.startsWith('/')) {
    console.log(`📥 Comando detectado pela sessão do cliente (fromMe=${message.fromMe === true || message.sender?.isMe === true}).`);
  }

  const fotoPendente = ContentQueueService.isImageAttachment(message) &&
    ContentQueueService.temFotoPendente();
  if (message.isGroupMsg === true && message.fromMe === true && /^\/mencionar(?:\s|$)/i.test(texto)) {
    if (isUserActive(numeroCliente) && mencionarLigado(numeroCliente)) {
      try {
        await client.mencionarTodos(message.chatId, texto.replace(/^\/mencionar/i, '').trim());
      } catch (erro) {
        console.error('❌ Não consegui mencionar o grupo:', erro);
      }
    }
    return;
  }
  if (
    message.broadcast === true ||
    String(message.from ?? '') === 'status@broadcast' ||
    message.isGroupMsg === true ||
    String(message.from ?? '').endsWith('@g.us')
  ) return;
  if (!texto.startsWith('/') && !fotoPendente) return;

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

  if (fotoPendente && !ContentQueueService.claimPendingPhotoMessage(message)) {
    return;
  }

  console.log(`✅ Comando do cliente validado: ${texto.trim().split(/\s+/, 1)[0]}`);
  const mensagemComando = fotoPendente
    ? {
        ...message,
        body: '/foto',
        caption: caption || body,
        _uploadFotoPendente: true
      }
    : texto === body
      ? message
      : { ...message, body: texto };
  await runWithTenant(numeroCliente, () =>
    processarComandoCliente(client, mensagemComando, numeroCliente)
  );
}

// ==============================================
// 🚀 INICIALIZAÇÃO DO WHATSAPP
// ==============================================
async function iniciarBot(): Promise<void> {
  await WatermarkService.carregar();
  console.log('🔐 Solicitando código de pareamento do WhatsApp para a conta administradora...');

  const client = await WhatsAppSession.create({
    sessionName: 'admin',
    phoneNumber: BOT_CONFIG.adminNumber,
    onPairingCode: (code) => {
      console.log('\n========================================');
      console.log('📱 CÓDIGO DE PAREAMENTO DO WHATSAPP');
      console.log('No celular: Aparelhos conectados → Conectar aparelho → Conectar com número de telefone');
      console.log('========================================');
      console.log(`\x1b[1;30;103m   ${code}   \x1b[0m`);
    },
    onPairingError: () => {
      console.error('❌ Não foi possível gerar o código de pareamento do administrador.');
    },
    onFatalError: (error) => {
      console.error('❌ A sessão administradora foi desconectada. Verifique a autenticação antes de reiniciar o bot:', error);
      process.exitCode = 1;
    }
  });

  await client.waitUntilOpen();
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
  process.exitCode = 1;
});

let encerrando = false;
async function encerrarSessoes(signal: NodeJS.Signals): Promise<void> {
  if (encerrando) return;
  encerrando = true;
  console.log(`Encerrando as sessões WhatsApp após ${signal}...`);
  try {
    await WhatsAppSession.closeAll();
    process.exit(0);
  } catch (erro) {
    console.error('❌ Não foi possível salvar/encerrar todas as sessões WhatsApp:', erro);
    process.exit(1);
  }
}

process.once('SIGINT', () => { void encerrarSessoes('SIGINT'); });
process.once('SIGTERM', () => { void encerrarSessoes('SIGTERM'); });

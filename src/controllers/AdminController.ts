// ==============================================
// CONTROLADOR DO ADMINISTRADOR
// Todos os comandos exclusivos do ADM ficam aqui!
// ==============================================

import { v4 as uuidv4 } from 'uuid';
import { createHash, randomBytes } from 'node:crypto';

import {
  createUser, findUserByNumber, updateUser, deleteUser, users,
  createGroup, updateGroup, deleteGroup, getGroups,
  getContentQueue, getSchedulerConfiguration,
  setSchedulerStatus, setSchedulerInterval, setSchedulerDeleteTime
} from '../database/memory.db';
import { SchedulerService } from '../services/SchedulerService';
import { MessageService } from '../services/MessageService';
import { runWithTenant } from '../services/TenantContext';
import { BOT_CONFIG } from '../config/bot.config';

import type { Group } from '../models/Group';
import { DEFAULT_CLIENT_PERMISSIONS, type User } from '../models/User';
import { SchedulerStatus } from '../types';
import { WatermarkService } from '../services/WatermarkService';

export class AdminController {

  public static async configurarMarcaDagua(acao: string): Promise<string> {
    const comando = acao.toLowerCase();

    if (comando === 'ativar') {
      await WatermarkService.definirAtiva(true);
      return [
        '✅ *Assinatura ativada!*',
        '',
        'O link será acrescentado ao final de todos os próximos disparos para grupos.',
        `🔗 ${BOT_CONFIG.whatsappLink}`,
        '',
        'A configuração continuará ativa após reiniciar o bot.',
        'Para desligar, use /marcaagua desativar.'
      ].join('\n');
    }

    if (comando === 'desativar') {
      await WatermarkService.definirAtiva(false);
      return [
        '⏸️ *Assinatura desativada.*',
        '',
        'O link não será acrescentado aos próximos disparos.',
        'A alteração foi salva e continuará desativada após reiniciar o bot.'
      ].join('\n');
    }

    if (comando === 'status') {
      return [
        '🔗 *Status da assinatura*',
        '',
        `📌 Estado: ${WatermarkService.isAtiva() ? '🟢 Ativada' : '🔴 Desativada'}`,
        `🌐 Link: ${BOT_CONFIG.whatsappLink}`,
        '',
        'Ativar: /marcaagua ativar',
        'Desativar: /marcaagua desativar'
      ].join('\n');
    }

    return [
      '⚠️ *Como controlar a assinatura*',
      '',
      '/marcaagua ativar',
      '└ Inclui seu link nos próximos disparos.',
      '',
      '/marcaagua desativar',
      '└ Para de incluir seu link.',
      '',
      '/marcaagua status',
      '└ Mostra se a assinatura está ativa.'
    ].join('\n');
  }

  // ==============================================
  // 🧑‍💼 COMANDOS DE USUÁRIOS
  // ==============================================

  // 📝 /cadastrarusuario NUMERO DIAS
  public static cadastrarUsuario(numero: string, dias: number): string {
    const numeroNormalizado = numero.replace(/\D/g, '');
    if (numeroNormalizado.length < 8 || numeroNormalizado.length > 15) {
      return '❌ *Número inválido*\n\nInforme o número do cliente com código do país. Exemplo: 5511999999999.';
    }
    if (!this.validarDias(dias)) {
      return '❌ *Validade inválida*\n\nInforme de 1 a 36500 dias. Exemplo: /cadastrarusuario 5511999999999 30.';
    }

    const jaExiste = findUserByNumber(numeroNormalizado);
    if (jaExiste) {
      return [
        '⚠️ *Usuário já cadastrado*',
        '',
        `👤 Número: ${jaExiste.number}`,
        '',
        'ℹ️ Nenhuma alteração foi feita.',
        'Para migrar um cadastro antigo, use /renovarusuario NUMERO DIAS e depois /gerarkey NUMERO.',
        'Para clientes já ativos, use /gerarkey para substituir a key ou /renovarusuario para estender a validade.'
      ].join('\n');
    }

    const chave = this.gerarChaveAtivacao();
    const expiracao = new Date(Date.now() + dias * 24 * 60 * 60 * 1000);
    const novoUsuario: User = {
      id: uuidv4(),
      number: numeroNormalizado,
      role: 'CLIENT',
      permissions: [...DEFAULT_CLIENT_PERMISSIONS],
      createdAt: new Date(),
      expirationDate: expiracao,
      activationKeyHash: createHash('sha256').update(chave).digest('hex'),
      activated: false
    };

    createUser(novoUsuario);
    return [
      '✅ *Usuário cadastrado com sucesso!*',
      '',
      `👤 Número: ${numeroNormalizado}`,
      '🔐 Perfil: Cliente',
      '✅ Todos os comandos do painel do cliente foram liberados.',
      `📅 Validade: ${dias} dia(s), até ${expiracao.toLocaleString('pt-BR')}.`,
      '',
      `🔑 *KEY DE USO ÚNICO:* ${chave}`,
      '',
      'Envie essa key ao cliente por um canal privado.',
      'Use /parear para iniciar uma sessão WhatsApp com esse número.',
      'Depois do pareamento, o cliente envia /key CHAVE no privado da própria conta.'
    ].join('\n');
  }

  private static gerarChaveAtivacao(): string {
    return `DIVU-${randomBytes(18).toString('hex').toUpperCase()}`;
  }

  private static validarDias(dias: number): boolean {
    return Number.isSafeInteger(dias) && dias > 0 && dias <= 36500;
  }

  public static gerarKey(numero: string): string {
    const usuario = findUserByNumber(numero);
    if (!usuario) {
      return '❌ Cliente não cadastrado. Use /cadastrarusuario NUMERO DIAS primeiro.';
    }

    const chave = this.gerarChaveAtivacao();
    const atualizou = updateUser(numero, {
      activationKeyHash: createHash('sha256').update(chave).digest('hex'),
      activated: false
    });
    if (!atualizou) {
      return '❌ Não foi possível gerar uma key para esse cliente.';
    }
    runWithTenant(usuario.number, () => SchedulerService.parar(false));

    return `🔑 *KEY DE USO ÚNICO:* ${chave}\n\nEla substitui qualquer key anterior. O cliente deve enviar /key ${chave} pelo privado da conta pareada.`;
  }

  public static renovarUsuario(numero: string, dias: number): string {
    const usuario = findUserByNumber(numero);
    if (!usuario) return '❌ Cliente não encontrado.';
    if (!this.validarDias(dias)) {
      return '❌ Informe uma validade inteira de 1 a 36500 dias. Exemplo: /renovarusuario NUMERO 30';
    }

    const agora = Date.now();
    const inicio = Math.max(agora, usuario.expirationDate?.getTime() ?? agora);
    const expiracao = new Date(inicio + dias * 24 * 60 * 60 * 1000);
    updateUser(numero, { expirationDate: expiracao });
    return `✅ *Validade renovada!*\n\n👤 Cliente: ${usuario.number}\n📅 Válido até: ${expiracao.toLocaleString('pt-BR')}\n🔐 A sessão será liberada automaticamente se a key já tiver sido ativada.`;
  }

  // ✏️ /editarusuario NUMERO PERMISSAO
  public static editarUsuario(numero: string, permissao: string): string {
    const usuario = findUserByNumber(numero);
    if (!usuario) {
      return [
        '❌ *Usuário não encontrado*',
        '',
        `🔎 Número informado: ${numero}`,
        '',
        'ℹ️ Confira o número e cadastre o usuário antes de liberar permissões.'
      ].join('\n');
    }

    if (!usuario.permissions.includes(permissao)) {
      updateUser(numero, { permissions: [...usuario.permissions, permissao] });
    }

    return [
      '✅ *Permissão atualizada!*',
      '',
      `👤 Usuário: ${numero}`,
      `🔓 Comando liberado: /${permissao}`,
      '',
      'O cliente já pode usar este comando pelo /menu.'
    ].join('\n');
  }

  // 🗑️ /excluirusuario NUMERO
  public static excluirUsuario(numero: string): string {
    runWithTenant(numero, () => SchedulerService.parar(false));
    const resultado = deleteUser(numero);
    if (!resultado) {
      return '❌ *Usuário não encontrado*\n\nℹ️ Confira o número informado e tente novamente.';
    }
    return [
      '🗑️ *Usuário excluído!*',
      '',
      `👤 Número: ${numero}`,
      '',
      'O usuário não terá mais acesso aos comandos do bot.'
    ].join('\n');
  }

  // 📋 /listarusuarios
  public static listarUsuarios(): string {
    if (users.length === 0) {
      return '📋 *Usuários cadastrados*\n\nNenhum usuário encontrado.\n\nUse /cadastrarusuario para adicionar o primeiro cliente.';
    }

    let resposta = `📋 *Lista de usuários (${users.length})*\n\n`;
    for (const u of users) {
      resposta += [
        `👤 *${u.number}*`,
        `🪪 Perfil: ${u.role}`,
        `📅 Validade: ${u.expirationDate?.toLocaleDateString('pt-BR') ?? 'Sem validade'}`,
        `🔐 Ativação: ${u.activated ? 'Ativada' : u.activationKeyHash ? 'Aguardando key' : 'Não configurada'}`,
        `🔐 Permissões: ${u.permissions.map(permissao => `/${permissao}`).join(' • ') || 'Nenhuma'}`,
        '──────────────'
      ].join('\n') + '\n';
    }
    return resposta;
  }

  // ==============================================
  // 👥 COMANDOS DE GRUPOS
  // ==============================================

  // 📝 /cadastrargrupo NUMERO NOME
  public static cadastrarGrupo(numero: string, nome: string): string {
    if (!numero.trim() || !nome.trim()) {
      return '❌ Informe o identificador e o nome do grupo. Exemplo: /cadastrargrupo ID-DO-GRUPO Nome do grupo.';
    }

    const chatId = this.idCompletoGrupo(numero);
    const idNormalizado = this.normalizarIdGrupo(chatId);
    const jaExiste = getGroups().find(grupo =>
      this.normalizarIdGrupo(grupo.number) === idNormalizado
    );
    if (jaExiste) {
      return `⚠️ *Grupo já cadastrado*\n\n👥 Nome: ${jaExiste.name}\n🔢 Número: ${jaExiste.number}\n\nNenhuma alteração foi feita.`;
    }

    const novoGrupo: Group = {
      id: uuidv4(),
      number: chatId,
      name: nome,
      active: true,
      createdAt: new Date()
    };

    createGroup(novoGrupo);
    return [
      '✅ *Grupo cadastrado com sucesso!*',
      '',
      `👥 Nome: ${nome}`,
      `🔢 Número: ${chatId}`,
      '🟢 Status: Ativo',
      '',
      'Ele já poderá receber os disparos automáticos.'
    ].join('\n');
  }

  // 🔎 /buscagrupo
  public static async buscarGrupos(client: any): Promise<string> {
    if (typeof client.getAllGroups !== 'function') {
      return '❌ Esta sessão não suporta a busca automática de grupos.';
    }

    let gruposWhatsApp: any[];
    try {
      gruposWhatsApp = await client.getAllGroups();
    } catch (erro) {
      try {
        if (typeof client.getAllChats !== 'function') throw erro;
        const chats = await client.getAllChats();
        gruposWhatsApp = (Array.isArray(chats) ? chats : [])
          .filter(chat => String(chat?.id?._serialized ?? chat?.id ?? '').endsWith('@g.us'));
      } catch (fallbackErro) {
        console.error('❌ Não foi possível buscar os grupos do WhatsApp:', fallbackErro);
        return '❌ Não consegui consultar os grupos dessa conta. Tente novamente em instantes.';
      }
    }

    if (!Array.isArray(gruposWhatsApp) || gruposWhatsApp.length === 0) {
      return '📋 Nenhum grupo foi encontrado nesta conta.';
    }

    let novos = 0;
    let existentes = 0;
    const encontrados: string[] = [];

    for (const grupo of gruposWhatsApp) {
      const chatId = this.idCompletoGrupo(grupo);
      const numero = this.normalizarIdGrupo(chatId);
      const nome = String(grupo?.name ?? grupo?.formattedTitle ?? grupo?.contact?.name ?? 'Grupo sem nome').trim();
      if (!numero) continue;

      const cadastrado = getGroups().find(item =>
        this.normalizarIdGrupo(item.number) === numero
      );
      if (cadastrado) {
        updateGroup(cadastrado.number, {
          number: chatId,
          name: nome || 'Grupo sem nome'
        });
        existentes++;
      } else {
        createGroup({
          id: uuidv4(),
          number: chatId,
          name: nome || 'Grupo sem nome',
          active: true,
          createdAt: new Date()
        });
        novos++;
      }
      encontrados.push(`👥 ${nome || 'Grupo sem nome'}\n🔢 ${numero}`);
    }

    if (encontrados.length === 0) {
      return '📋 Nenhum grupo válido foi encontrado nesta conta.';
    }

    return [
      `🔎 *Busca concluída*`,
      '',
      `📥 Novos grupos: ${novos}`,
      `✅ Já cadastrados: ${existentes}`,
      '',
      encontrados.join('\n──────────────\n')
    ].join('\n');
  }

  private static normalizarIdGrupo(valor: unknown): string {
    return String(
      typeof valor === 'object' && valor !== null
        ? (valor as any)._serialized ?? (valor as any).id ?? valor
        : valor
    ).replace(/@g\.us$/i, '').replace(/\D/g, '');
  }

  private static idCompletoGrupo(valor: unknown): string {
    const id = String(
      typeof valor === 'object' && valor !== null
        ? (valor as any).id?._serialized ??
          (valor as any).id ??
          (valor as any).wid?._serialized ??
          (valor as any)._serialized ??
          ''
        : valor
    ).trim();
    if (!id) return '';
    return /@g\.us$/i.test(id) ? id : `${id}@g.us`;
  }

  private static async listarGruposParticipantes(
    client: any
  ): Promise<Array<{ numero: string; chatId: string; nome: string }>> {
    let grupos: any[] = [];

    if (typeof client.getAllGroups === 'function') {
      try {
        grupos = await client.getAllGroups();
      } catch {
        grupos = [];
      }
    }

    if (grupos.length === 0 && typeof client.getAllChats === 'function') {
      try {
        const chats = await client.getAllChats();
        grupos = (Array.isArray(chats) ? chats : [])
          .filter(chat => String(chat?.id?._serialized ?? chat?.id ?? '').endsWith('@g.us'));
      } catch {
        grupos = [];
      }
    }

    const mapa = new Map<string, { chatId: string; nome: string }>();
    for (const grupo of grupos) {
      const chatId = this.idCompletoGrupo(grupo);
      const numero = this.normalizarIdGrupo(chatId);
      if (!numero) continue;
      const nome = String(
        grupo?.name ??
        grupo?.formattedTitle ??
        grupo?.contact?.name ??
        'Grupo sem nome'
      ).trim();
      mapa.set(numero, { chatId, nome: nome || 'Grupo sem nome' });
    }

    return [...mapa].map(([numero, grupo]) => ({
      numero,
      chatId: grupo.chatId,
      nome: grupo.nome
    }));
  }

  // ✅ /confirmagrupos
  public static async confirmarGrupos(client: any): Promise<string> {
    const participantes = await this.listarGruposParticipantes(client);
    if (participantes.length === 0) {
      return '❌ Não foi possível confirmar grupos ativos. Verifique se a sessão está conectada e tente novamente.';
    }

    let adicionados = 0;
    let confirmados = 0;
    let desativados = 0;
    const ativos = new Set(participantes.map(grupo => grupo.numero));

    for (const grupoParticipante of participantes) {
      const existente = getGroups().find(grupo =>
        this.normalizarIdGrupo(grupo.number) === grupoParticipante.numero
      );

      if (existente) {
        updateGroup(existente.number, {
          number: grupoParticipante.chatId,
          name: grupoParticipante.nome,
          active: true
        });
        confirmados++;
      } else {
        createGroup({
          id: uuidv4(),
          number: grupoParticipante.chatId,
          name: grupoParticipante.nome,
          active: true,
          createdAt: new Date()
        });
        adicionados++;
      }
    }

    for (const grupo of getGroups()) {
      const numero = this.normalizarIdGrupo(grupo.number);
      if (!ativos.has(numero) && grupo.active) {
        updateGroup(grupo.number, { active: false });
        desativados++;
      }
    }

    return [
      '✅ *Confirmação concluída*',
      '',
      `🟢 Grupos ativos confirmados: ${confirmados}`,
      `📥 Grupos novos salvos: ${adicionados}`,
      `🔴 Grupos marcados como inativos: ${desativados}`,
      '',
      'Somente os grupos ativos serão usados para a divulgação.'
    ].join('\n');
  }

  // 🗑️ /removergruposinativos
  public static async removerGruposInativos(client: any): Promise<string> {
    const participantes = await this.listarGruposParticipantes(client);
    if (participantes.length === 0) {
      return '❌ Não foi possível consultar os grupos ativos. Nenhum grupo foi removido.';
    }

    const ativos = new Set(participantes.map(grupo => grupo.numero));
    let removidos = 0;

    for (const grupo of [...getGroups()]) {
      const numero = this.normalizarIdGrupo(grupo.number);
      if (!ativos.has(numero) || grupo.active === false) {
        if (deleteGroup(grupo.number)) removidos++;
      }
    }

    return removidos > 0
      ? `🗑️ *Remoção concluída*\n\n${removidos} grupo(s) inativo(s) foram removidos da lista de divulgação.`
      : '✅ Nenhum grupo inativo foi encontrado. Sua lista já está atualizada.';
  }

  // 📋 /listargrupos
  public static listarGrupos(): string {
    const grupos = getGroups();
    if (grupos.length === 0) {
      return '📋 *Grupos cadastrados*\n\nNenhum grupo encontrado.\n\nEnvie /buscagrupo no painel do cliente para encontrar os grupos.';
    }

    let resposta = `📋 *Lista de grupos (${grupos.length})*\n\n`;
    for (const g of grupos) {
      resposta += [
        `👥 *${g.name}*`,
        `🔢 Número: ${g.number}`,
        `📌 Status: ${g.active ? '🟢 Ativo' : '🔴 Inativo'}`,
        '──────────────'
      ].join('\n') + '\n';
    }
    return resposta;
  }

  // ==============================================
  // ⏰ COMANDOS DE DISPARO AUTOMÁTICO
  // ==============================================

  // 🚀 /iniciardisparo
  public static async iniciarDisparo(): Promise<string> {
    const nomeModelo = SchedulerService.CONTENT_QUEUE_MODEL_NAME;
    const intervalo = getSchedulerConfiguration().intervalMinutes;

    const tempoAguardando = SchedulerService.tempoAguardandoReinicio();
    if (tempoAguardando > 0) {
      const minutos = Math.floor(tempoAguardando / 60);
      const segundos = tempoAguardando % 60;
      const tempoRestante = minutos > 0
        ? `${minutos} minuto${minutos === 1 ? '' : 's'}${segundos > 0 ? ` e ${segundos} segundo${segundos === 1 ? '' : 's'}` : ''}`
        : `${segundos} segundo${segundos === 1 ? '' : 's'}`;

      return [
        '⏳ *Aguarde antes de reiniciar o disparo*',
        '',
        `Depois de /parardisparo, é necessário esperar 5 minutos.`,
        `Tempo restante: ${tempoRestante}.`
      ].join('\n');
    }

    const sucesso = await SchedulerService.iniciar(intervalo, nomeModelo);
    if (!sucesso) {
      if (getContentQueue().length === 0) {
        return '📭 A fila de conteúdo está vazia. Salve textos com /texto ou envie /foto e, em seguida, mande a imagem antes de iniciar.';
      }
      return [
        '❌ *Disparo não iniciado*',
        '',
        `📋 Conteúdos na fila: ${getContentQueue().length}`,
        '',
        'Verifique se:',
        '1️⃣ Há grupos ativos cadastrados.',
        '2️⃣ O intervalo configurado com /tempo é válido.'
      ].join('\n');
    }

    setSchedulerStatus(SchedulerStatus.RUNNING);
    return [
      '🚀 *Disparo automático iniciado!*',
      '',
      `📋 Fila: ${getContentQueue().length} conteúdo(s), em rotação.`,
      `⏱️ Intervalo: ${intervalo} minuto${intervalo === 1 ? '' : 's'}`,
      '',
      'Use /parardisparo para encerrar o envio.'
    ].join('\n');
  }

  public static async testarDisparo(): Promise<string> {
    const grupos = getGroups().filter(grupo => grupo.active);
    if (grupos.length === 0) {
      return '📭 Não há grupos ativos para testar. Use /buscagrupo e /confirmagrupos primeiro.';
    }

    const conteudo = getContentQueue()[0];
    if (!conteudo) {
      return '📭 A fila está vazia. Adicione um texto com /texto ou envie /foto e, em seguida, mande a imagem.';
    }

    const resultados = await MessageService.enviarParaGrupos(grupos, conteudo);
    const enviados = resultados.filter(resultado => resultado.success).length;
    const falharam = resultados.length - enviados;
    const tipo = conteudo.type === 'image' ? 'Foto' : 'Texto';
    const status = resultados.map(resultado =>
      resultado.success
        ? `✅ ${resultado.name}`
        : `❌ ${resultado.name}: ${(resultado.error ?? 'Falha ao enviar.').slice(0, 180)}`
    );

    return [
      `🧪 *Teste de envio concluído — ${tipo}*`,
      '',
      `✅ Enviados: ${enviados}`,
      `❌ Falharam: ${falharam}`,
      '',
      ...status
    ].join('\n');
  }

  // ⏹️ /parardisparo
  public static pararDisparo(): string {
    SchedulerService.parar();
    setSchedulerStatus(SchedulerStatus.STOPPED);
    return '⏹️ *Disparo automático encerrado!*\n\n✅ O envio foi interrompido com sucesso.';
  }

  // ⏱️ /tempo MINUTOS
  public static definirTempo(minutos: number): string {
    if (!Number.isSafeInteger(minutos) || minutos <= 0 || minutos > SchedulerService.MAX_INTERVAL_MINUTES) {
      return `❌ *Intervalo inválido*\n\nInforme um número inteiro entre 1 e ${SchedulerService.MAX_INTERVAL_MINUTES} minutos.\nExemplo: /tempo 15`;
    }

    const atualizado = SchedulerService.alterarIntervalo(minutos);
    setSchedulerInterval(minutos);
    return atualizado
      ? `⏱️ *Intervalo atualizado*\n\nNovo intervalo: ${minutos} minuto${minutos === 1 ? '' : 's'}.\n\nO disparo atual será repetido com esse intervalo.`
      : `⏱️ *Intervalo atualizado*\n\nNovo intervalo: ${minutos} minuto${minutos === 1 ? '' : 's'}.\n\nUse /iniciardisparo para iniciar o envio automático.`;
  }

  // 🗑️ /apagarmensagem MINUTOS
  public static definirPrazoApagarMensagem(minutos: number): string {
    if (!Number.isInteger(minutos) || minutos <= 0) {
      return '❌ *Tempo inválido*\n\nInforme um número inteiro maior que zero. Exemplo: /apagarmensagem 60';
    }

    setSchedulerDeleteTime(minutos);
    return `🧹 *Prazo para limpar grupos atualizado*\n\nApós cada próximo envio do bot, a contagem começará. Depois de ${minutos} minuto${minutos === 1 ? '' : 's'}, todo o histórico local daquele grupo será apagado na conta pareada, inclusive mensagens recebidas. Isso não apaga mensagens nos celulares dos outros participantes.`;
  }
}

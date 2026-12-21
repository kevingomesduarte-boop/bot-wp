// ==============================================
// CONTROLADOR DO ADMINISTRADOR
// Todos os comandos exclusivos do ADM ficam aqui!
// ==============================================

import { v4 as uuidv4 } from 'uuid';
import { createHash, randomBytes } from 'node:crypto';

import {
  createUser, findUserByNumber, updateUser, deleteUser, users,
  createGroup, findGroupByNumber, updateGroup, deleteGroup, getGroups,
  createMessageTemplate, findMessageTemplateByName, updateMessageTemplate, deleteMessageTemplate, getMessageTemplates,
  getContentQueue,
  setSchedulerStatus, setSchedulerInterval, setSchedulerDeleteTime
} from '../database/memory.db';
import { SchedulerService } from '../services/SchedulerService';
import { runWithTenant } from '../services/TenantContext';
import { BOT_CONFIG } from '../config/bot.config';

import type { Group } from '../models/Group';
import type { MessageTemplate } from '../models/MessageTemplate';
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

    const jaExiste = findGroupByNumber(numero);
    if (jaExiste) {
      return `⚠️ *Grupo já cadastrado*\n\n👥 Nome: ${nome}\n🔢 Número: ${numero}\n\nNenhuma alteração foi feita.`;
    }

    const novoGrupo: Group = {
      id: uuidv4(),
      number: numero,
      name: nome,
      active: true,
      createdAt: new Date()
    };

    createGroup(novoGrupo);
    return [
      '✅ *Grupo cadastrado com sucesso!*',
      '',
      `👥 Nome: ${nome}`,
      `🔢 Número: ${numero}`,
      '🟢 Status: Ativo',
      '',
      'Ele já poderá receber os disparos automáticos.'
    ].join('\n');
  }

  // ✏️ /editargrupo NUMERO NOVONOME
  public static editarGrupo(numero: string, novoNome: string): string {
    if (!numero.trim() || !novoNome.trim()) {
      return '❌ Informe o identificador e o novo nome. Exemplo: /editargrupo ID-DO-GRUPO Novo nome.';
    }

    const resultado = updateGroup(numero, { name: novoNome });
    if (!resultado) {
      return `❌ *Grupo não encontrado*\n\n🔎 Número informado: ${numero}\n\nℹ️ Confira os dados e tente novamente.`;
    }
    return `✅ *Grupo atualizado!*\n\n🔢 Número: ${numero}\n👥 Novo nome: ${novoNome}`;
  }

  // 🗑️ /excluirgrupo NUMERO
  public static excluirGrupo(numero: string): string {
    const resultado = deleteGroup(numero);
    if (!resultado) {
      return `❌ *Grupo não encontrado*\n\n🔎 Número informado: ${numero}\n\nℹ️ Confira os dados e tente novamente.`;
    }
    return `🗑️ *Grupo excluído!*\n\n🔢 Número: ${numero}\n\nEle não receberá mais mensagens de disparo.`;
  }

  // 📋 /listargrupos
  public static listarGrupos(): string {
    const grupos = getGroups();
    if (grupos.length === 0) {
      return '📋 *Grupos cadastrados*\n\nNenhum grupo encontrado.\n\nUse /cadastrargrupo para adicionar o primeiro destino.';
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
  // 💬 COMANDOS DE MODELOS DE MENSAGEM
  // ==============================================

  // 📝 /criarmensagem NOME CONTEUDO
  public static criarMensagem(nome: string, conteudo: string): string {
    if (!nome.trim() || !conteudo.trim()) {
      return '❌ Informe um nome e o conteúdo da mensagem. Exemplo: /criarmensagem oferta Minha mensagem.';
    }

    const jaExiste = findMessageTemplateByName(nome);
    if (jaExiste) {
      return `⚠️ *Modelo já existe*\n\n💬 Nome: ${nome}\n\nUse /editarmensagem para alterar o conteúdo.`;
    }

    const novoModelo: MessageTemplate = {
      id: uuidv4(),
      name: nome,
      content: conteudo,
      createdAt: new Date()
    };

    createMessageTemplate(novoModelo);
    return [
      '✅ *Modelo criado com sucesso!*',
      '',
      `💬 Nome: ${nome}`,
      '📝 Conteúdo salvo e pronto para uso.',
      '',
      `Use /disparar ${nome} INTERVALO`
    ].join('\n');
  }

  // ✏️ /editarmensagem NOME NOVOCONTEUDO
  public static editarMensagem(nome: string, novoConteudo: string): string {
    if (!nome.trim() || !novoConteudo.trim()) {
      return '❌ Informe o nome do modelo e o novo conteúdo.';
    }

    const resultado = updateMessageTemplate(nome, { content: novoConteudo });
    if (!resultado) {
      return `❌ *Modelo não encontrado*\n\n💬 Nome informado: ${nome}\n\nℹ️ Confira o nome em /listarmensagens.`;
    }
    return `✅ *Modelo atualizado!* \n\n💬 Nome: ${nome}\n📝 O novo conteúdo já está salvo.`;
  }

  // 🗑️ /excluirmensagem NOME
  public static excluirMensagem(nome: string): string {
    const resultado = deleteMessageTemplate(nome);
    if (!resultado) {
      return `❌ *Modelo não encontrado*\n\n💬 Nome informado: ${nome}\n\nℹ️ Confira o nome em /listarmensagens.`;
    }
    return `🗑️ *Modelo excluído!*\n\n💬 Nome: ${nome}\n\nEle não poderá mais ser usado em novos disparos.`;
  }

  // 📋 /listarmensagens
  public static listarMensagens(): string {
    const modelos = getMessageTemplates();
    if (modelos.length === 0) {
      return '📋 *Modelos de mensagem*\n\nNenhum modelo encontrado.\n\nUse /criarmensagem para criar o primeiro modelo.';
    }

    let resposta = `📋 *Lista de modelos (${modelos.length})*\n\n`;
    for (const m of modelos) {
      resposta += [
        `💬 *${m.name}*`,
        `📝 Conteúdo: ${m.content}`,
        '──────────────'
      ].join('\n') + '\n';
    }
    return resposta;
  }

  // ==============================================
  // ⏰ COMANDOS DE DISPARO AUTOMÁTICO
  // ==============================================

  // 🚀 /disparar NOME
  public static async disparar(nomeModelo: string, intervalo: number): Promise<string> {
    const usandoFila = nomeModelo === SchedulerService.CONTENT_QUEUE_MODEL_NAME;
    if (!Number.isSafeInteger(intervalo) || intervalo <= 0 || intervalo > SchedulerService.MAX_INTERVAL_MINUTES) {
      const exemplo = usandoFila ? '/disparar 30' : '/disparar oferta 30';
      return `❌ *Intervalo inválido*\n\nInforme um número inteiro entre 1 e ${SchedulerService.MAX_INTERVAL_MINUTES} minutos.\nExemplo: ${exemplo}`;
    }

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
      if (usandoFila && getContentQueue().length === 0) {
        return '📭 A fila de conteúdo está vazia. Salve textos com /texto ou envie fotos com a legenda /foto antes de iniciar.';
      }
      return [
        '❌ *Disparo não iniciado*',
        '',
        usandoFila ? `📋 Conteúdos na fila: ${getContentQueue().length}` : `💬 Modelo solicitado: ${nomeModelo}`,
        '',
        'Verifique se:',
        ...(usandoFila ? [] : ['1️⃣ O modelo existe.']),
        '2️⃣ Há grupos cadastrados.',
        '3️⃣ O intervalo informado é válido.'
      ].join('\n');
    }

    setSchedulerStatus(SchedulerStatus.RUNNING);
    return [
      '🚀 *Disparo automático iniciado!*',
      '',
      usandoFila ? `📋 Fila: ${getContentQueue().length} conteúdo(s), em rotação.` : `💬 Modelo: ${nomeModelo}`,
      `⏱️ Intervalo: ${intervalo} minuto${intervalo === 1 ? '' : 's'}`,
      '',
      'Use /parardisparo para encerrar o envio.'
    ].join('\n');
  }

  public static dispararFila(intervalo: number): Promise<string> {
    return this.disparar(SchedulerService.CONTENT_QUEUE_MODEL_NAME, intervalo);
  }

  // ⏹️ /parardisparo
  public static pararDisparo(): string {
    SchedulerService.parar();
    setSchedulerStatus(SchedulerStatus.STOPPED);
    return '⏹️ *Disparo automático encerrado!*\n\n✅ O envio foi interrompido com sucesso.';
  }

  // ⏱️ /intervalo MINUTOS
  public static definirIntervalo(minutos: number): string {
    if (!Number.isSafeInteger(minutos) || minutos <= 0 || minutos > SchedulerService.MAX_INTERVAL_MINUTES) {
      return `❌ *Intervalo inválido*\n\nInforme um número inteiro entre 1 e ${SchedulerService.MAX_INTERVAL_MINUTES} minutos.\nExemplo: /intervalo 15`;
    }

    const atualizado = SchedulerService.alterarIntervalo(minutos);
    setSchedulerInterval(minutos);
    return atualizado
      ? `⏱️ *Intervalo atualizado*\n\nNovo intervalo: ${minutos} minuto${minutos === 1 ? '' : 's'}.\n\nO disparo atual será repetido com esse intervalo.`
      : `⏱️ *Intervalo atualizado*\n\nNovo intervalo: ${minutos} minuto${minutos === 1 ? '' : 's'}.\n\nUse /disparar para iniciar o próximo envio automático.`;
  }

  // 🗑️ /tempoapagar MINUTOS
  public static definirTempoApagar(minutos: number): string {
    if (!Number.isInteger(minutos) || minutos <= 0) {
      return '❌ *Tempo inválido*\n\nInforme um número inteiro maior que zero. Exemplo: /tempoapagar 60';
    }

    setSchedulerDeleteTime(minutos);
    return `🗑️ *Exclusão automática atualizada*\n\nTempo configurado: ${minutos} minuto${minutos === 1 ? '' : 's'}.\n\nAs próximas mensagens seguirão esse prazo.`;
  }
}

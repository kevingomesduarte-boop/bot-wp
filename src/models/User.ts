// ==============================================
// MODELO DE USUÁRIO
// Define como será salvo cada usuário (ADM ou Cliente)
// ==============================================

export const DEFAULT_CLIENT_PERMISSIONS = [
  'listargrupos',
  'entra',
  'buscagrupo',
  'confirmagrupos',
  'removergruposinativos',
  'texto',
  'foto',
  'conteudo',
  'excluirconteudo',
  'apagarmensagem',
  'disparar',
  'iniciardisparo',
  'tempo',
  'parardisparo'
];

export interface User {
  // 🔑 ID único do usuário
  id: string;

  // 📱 Número do WhatsApp
  number: string;

  // 👑 Perfil: ADMIN ou CLIENTE
  role: 'ADMIN' | 'CLIENT';

  // 📅 Data de expiração (apenas para clientes)
  expirationDate?: Date;

  activationKeyHash?: string;
  activated?: boolean;
  sessionName?: string;

  // 🔐 Lista de comandos/permissões liberadas para esse cliente
  permissions: string[];

  // 📆 Data em que foi cadastrado
  createdAt: Date;
}

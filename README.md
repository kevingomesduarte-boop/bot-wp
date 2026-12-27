# Divu Bot

Bot de gerenciamento de divulgações pelo WhatsApp, desenvolvido com
Node.js, TypeScript e [WPPConnect](https://wppconnect.io/).
O projeto oferece um painel de administração e sessões independentes para
clientes. Cada cliente prepara a própria fila de textos e imagens, seleciona
os grupos da sua conta e pode controlar envios manuais ou automáticos.

> **Use com responsabilidade:** envie conteúdo somente para grupos em que
> você tem autorização para publicar e respeite as regras do WhatsApp e dos
> participantes. O comando de teste `/disparar` também envia mensagens reais.

## Índice

- [O que o projeto faz](#o-que-o-projeto-faz)
- [Tecnologias e estrutura](#tecnologias-e-estrutura)
- [Requisitos](#requisitos)
- [Instalação e configuração](#instalação-e-configuração)
- [Primeira execução e ativação de clientes](#primeira-execução-e-ativação-de-clientes)
- [Comandos do administrador](#comandos-do-administrador)
- [Comandos do cliente](#comandos-do-cliente)
- [Como funciona a fila e o agendamento](#como-funciona-a-fila-e-o-agendamento)
- [Dados, sessões e backups](#dados-sessões-e-backups)
- [Build e validação](#build-e-validação)
- [Implantação na Discloud](#implantação-na-discloud)
- [Limitações conhecidas](#limitações-conhecidas)

## O que o projeto faz

- Conecta uma conta de WhatsApp administradora e contas de clientes usando
  sessões próprias do WPPConnect.
- Permite ao administrador cadastrar clientes com prazo de validade,
  gerar chaves de ativação de uso único, iniciar o pareamento e renovar ou
  remover cadastros.
- Mantém grupos, conteúdo e configurações de envio separados por cliente.
- Permite salvar textos e imagens em uma fila de conteúdo.
- Localiza os grupos em que a conta do cliente participa e permite confirmar
  quais continuam ativos.
- Envia manualmente um item para os grupos ativos ou inicia o envio automático
  em rotação, no intervalo configurado.
- Pode acrescentar o link de contato do administrador ao final dos envios.
- Pode limpar o histórico local de um grupo depois de um prazo configurado.

As mensagens são enviadas pela conta de WhatsApp que pareou a sessão
correspondente. O bot não cria um número de WhatsApp separado.

## Tecnologias e estrutura

- **Node.js** executa o projeto e gerencia dependências pelo npm.
- **TypeScript** implementa os controladores e serviços.
- **WPPConnect** conecta e opera as sessões do WhatsApp.
- **Puppeteer/Chromium** é usado pelo WPPConnect para as sessões headless.
- **esbuild** gera o bundle JavaScript de produção.
- **Sharp** e `bmp-js` convertem imagens da fila para JPEG.
- Os cadastros e configurações são armazenados em arquivos JSON locais.

Principais diretórios:

| Caminho | Responsabilidade |
| --- | --- |
| `src/bot/` | Inicialização das sessões e roteamento das mensagens/comandos. |
| `src/controllers/` | Comandos e regras dos painéis do administrador e do cliente. |
| `src/services/` | Sessões dos clientes, fila, envios, agendamentos e assinatura. |
| `src/database/` | Leitura e gravação dos cadastros e dados por cliente. |
| `src/models/` | Tipos dos usuários, grupos e itens de conteúdo. |
| `src/config/bot.config.ts` | Número de administração e valores padrão do bot. |
| `data/` | Dados operacionais e mídia da fila; não deve ser versionado. |
| `tokens/` | Sessões/perfis locais do WhatsApp; não deve ser versionado. |

## Requisitos

- Windows ou Linux com acesso à internet.
- Node.js 24 ou superior e npm.
- Uma conta de WhatsApp para o administrador.
- Uma conta de WhatsApp para cada cliente que usará o painel.
- Acesso de administrador aos grupos em que o bot deve publicar.

As sessões headless dos clientes usam memória adicional. Dimensione o servidor
de acordo com a quantidade de sessões simultâneas.

## Instalação e configuração

Clone o repositório, abra o terminal na pasta do projeto e instale as
dependências:

```bash
npm install
```

Antes de iniciar o bot, edite `src/config/bot.config.ts`:

```ts
export const BOT_CONFIG = {
  adminNumber: '5592985870610',
  whatsappLink: 'https://wa.me/message/3WJTZENESZ43L1'
};
```

- `adminNumber`: número da conta de administração com código do país, somente
  dígitos (por exemplo, código do país seguido de DDD e número).
- `whatsappLink`: link que pode ser acrescentado às mensagens quando a
  assinatura estiver ativada.

Novos tenants começam com intervalo de 30 minutos e prazo de limpeza de
60 minutos. Esses valores podem ser alterados pelos comandos `/tempo` e
`/apagarmensagem`; os campos `defaultIntervalMinutes` e `defaultDeleteMinutes`
que também existem no arquivo de configuração não alteram atualmente os
valores iniciais persistidos.

Não publique números, links privados, arquivos de sessão ou dados de clientes
sem autorização. `data/` e `tokens/` são ignorados pelo Git; mantenha-os fora
de commits e de cópias públicas.

## Primeira execução e ativação de clientes

### Conectar a conta administradora

Inicie o modo de desenvolvimento:

```bash
npm run dev
```

Na primeira execução, acompanhe o terminal: o WPPConnect tenta exibir o código
oficial de pareamento. Se a geração falhar, ele tenta mostrar um QR Code como
alternativa. No WhatsApp da conta configurada como administradora, use
**Aparelhos conectados → Conectar aparelho** e escolha o método correspondente.
O processo precisa continuar ativo para que o bot receba comandos.

O administrador envia seus comandos no chat consigo mesmo. Use `/menu` ou
`/ajuda` para consultar o painel.

### Cadastrar e conectar um clientes

1. No chat do administrador consigo mesmo, cadastre o número do cliente
   (incluindo o código do país) e a validade em dias:

   ```text
   /cadastrarusuario 5511999999999 30
   ```

2. Envie ao cliente, por um canal privado, a key de uso único retornada.
3. Inicie o pareamento da conta do cliente:

   ```text
   /parear 5511999999999
   ```

4. O código de pareamento do WhatsApp será enviado ao chat do administrador.
   O cliente deve inseri-lo na tela **Aparelhos conectados** do próprio
   WhatsApp.
5. Depois de conectar, o cliente abre o chat consigo mesmo e ativa o cadastro:

   ```text
   /key KEY_RECEBIDA
   ```

6. O cliente consulta seu painel com `/menu`.

A key é validada por hash e pode ser usada uma única vez. Se precisar
substituí-la, o administrador pode usar `/gerarkey NUMERO`; a nova key
substitui a anterior e precisa ser ativada pelo cliente. A validade começa no
cadastro. `/renovarusuario` estende a validade atual, ou começa a contar de
agora se o cadastro já tiver vencido.

O pareamento do cliente é associado ao cadastro e pode ser restaurado quando o
bot reinicia, desde que os dados e os arquivos locais da sessão tenham sido
preservados. Ao vencer a licença, os comandos e envios do cliente são
suspensos; os arquivos da sessão não são apagados automaticamente.

## Comandos do administrador

Os comandos administrativos devem ser enviados pela conta administradora no
chat consigo mesma.

| Comando | Descrição |
| --- | --- |
| `/menu` ou `/ajuda` | Mostra o painel e a lista de comandos. |
| `/cadastrarusuario NUMERO DIAS` | Cadastra um cliente e gera uma key de ativação. A validade aceita de 1 a 36.500 dias. |
| `/gerarkey NUMERO` | Gera uma nova key de uso único e substitui a anterior. |
| `/renovarusuario NUMERO DIAS` | Acrescenta dias à validade do cliente. |
| `/parear NUMERO` | Inicia o pareamento da sessão WhatsApp do cliente. |
| `/listarusuarios` | Lista clientes, validade, estado de ativação e permissões. |
| `/editarusuario NUMERO PERMISSAO` | Acrescenta a permissão indicada ao cadastro. |
| `/excluirusuario NUMERO` | Exclui o cadastro e interrompe o agendamento do cliente. |
| `/listargrupos` | Lista os grupos cadastrados na sessão administradora. |
| `/disparar` | Envia o primeiro item da fila para os grupos ativos da sessão administradora. É um envio real. |
| `/iniciardisparo` | Inicia o envio automático da fila da sessão administradora. |
| `/parardisparo` | Interrompe o envio automático. |
| `/tempo MINUTOS` | Define o intervalo entre rodadas automáticas. |
| `/apagarmensagem MINUTOS` | Define quando limpar o histórico local após um envio. |
| `/marcaagua ativar` | Acrescenta o link configurado aos próximos envios. |
| `/marcaagua desativar` | Para de acrescentar o link. |
| `/marcaagua status` | Consulta o estado da assinatura. |
| `/reiniciar` | Encerra o processo; a hospedagem precisa iniciá-lo novamente. |

Novos cadastros recebem as permissões padrão do painel do cliente. O comando
`/editarusuario` adiciona uma permissão; não é um comando para revogá-la.

## Comandos do cliente

O cliente usa o painel no chat consigo mesmo, pela conta que pareou e ativou.
Comandos enviados em grupos ou por outra pessoa não são processados como
comandos do painel.

| Comando | Descrição |
| --- | --- |
| `/menu` ou `/ajuda` | Mostra os comandos liberados para o cliente. |
| `/key SUA-KEY` | Ativa o cadastro após o pareamento. |
| `/texto SUA MENSAGEM` | Adiciona um texto à fila. |
| `/foto` | Cria um pedido de foto; envie a imagem em outra mensagem dentro de 10 minutos. |
| `/foto LEGENDA` | Cria o pedido de foto com uma legenda inicial. |
| `/legenda TEXTO` | Adiciona ou atualiza a legenda da última foto na fila. |
| `/conteudo` | Lista os itens da fila. |
| `/excluirconteudo NUMERO` | Remove um item da fila pelo número mostrado em `/conteudo`. |
| `/buscagrupo` | Localiza e cadastra os grupos em que a conta participa. |
| `/confirmagrupos` | Atualiza os grupos participantes e marca como inativos os grupos dos quais a conta saiu. |
| `/removergruposinativos` | Remove da lista os grupos inativos ou que não pertencem mais à conta. |
| `/listargrupos` | Lista grupos e seus estados. |
| `/entra LINK` | Mostra links de convite para o cliente abrir e entrar nos grupos por conta própria. Aceita vários links. |
| `/disparar` | Envia o primeiro item da fila uma vez para cada grupo ativo. É um envio real. |
| `/iniciardisparo` | Inicia o envio automático e a rotação da fila. |
| `/tempo MINUTOS` | Define o intervalo entre rodadas automáticas. |
| `/parardisparo` | Interrompe o envio automático. |
| `/apagarmensagem MINUTOS` | Define o prazo para a limpeza do histórico local após um envio. |

## Como funciona a fila e o agendamento

- A fila é independente para cada sessão/cliente e é persistida em `data/`.
- Textos entram na fila por `/texto`; imagens são adicionadas com `/foto` e o
  anexo enviado em seguida.
- Imagens de até 10 MB são convertidas para JPEG antes de serem salvas. A
  compatibilidade de formatos depende dos decodificadores disponíveis na
  instalação do Sharp; BMP também é tratado pelo projeto.
- `/conteudo` mostra os itens por número. `/excluirconteudo NUMERO` remove o
  item correspondente e, quando aplicável, o arquivo de imagem.
- `/disparar` envia o primeiro item da fila a todos os grupos ativos. Ele não
  remove o item da fila.
- `/iniciardisparo` envia uma rodada imediatamente e depois continua usando o
  intervalo configurado. Em cada rodada, os itens são enviados em rotação para
  os grupos ativos, com uma pausa de dois segundos entre grupos.
- O intervalo precisa ser um número inteiro de pelo menos um minuto. O valor
  inicial é de 30 minutos.
- Após parar um agendamento em execução, há um intervalo de espera de cinco
  minutos antes de poder iniciá-lo novamente.
- Uma licença expirada suspende os comandos e os envios daquele cliente.

### Atenção ao comando de limpeza

`/apagarmensagem MINUTOS` agenda uma limpeza do histórico **local** daquele
grupo na conta WhatsApp conectada, contando a partir do envio seguinte do bot
para o grupo. A limpeza pode remover também mensagens recebidas que estejam no
histórico local dessa conta. Ela não apaga as mensagens dos celulares dos
demais participantes. Use esse comando somente se compreender esse efeito.

## Dados, sessões e backups

O projeto não usa um banco de dados externo. Os arquivos são criados e mantidos
localmente:

- `data/users.json`: cadastros, validade, permissões e estado das keys.
- `data/tenants/NUMERO.json`: grupos, fila, intervalo e configurações de cada
  cliente; o tenant da administração também tem seu próprio arquivo.
- `data/tenants/NUMERO/media/`: imagens da fila convertidas para JPEG.
- `tokens/`: sessões e perfis locais usados pelo WPPConnect/Chromium.

Faça backups seguros de `data/` e `tokens/` antes de trocar de máquina,
reinstalar ou atualizar a implantação. Restrinja o acesso a esses backups:
eles contêm dados operacionais e sessões autenticadas. Não os envie ao GitHub,
não os compartilhe publicamente e não os apague durante uma atualização se
quiser preservar cadastros, filas e sessões.

O `.gitignore` exclui `data/` e `tokens/` do versionamento. Em produção, esses
diretórios precisam continuar disponíveis em armazenamento persistente; se
forem apagados, o bot poderá perder cadastros e exigir novo pareamento.

## Build e validação

Para executar em desenvolvimento, com reinicialização ao alterar arquivos:

```bash
npm run dev
```

Para validar os tipos:

```bash
npm run typecheck
```

Para gerar o build de produção:

```bash
npm run build
```

O build é gravado em `dist/`. Para iniciar a versão compilada:

```bash
npm run start
```

## Implantação na Discloud

O repositório inclui `discloud.config` com os comandos de build e inicialização
do projeto.

1. Configure `adminNumber` e `whatsappLink` em `src/config/bot.config.ts`.
2. `MAIN` aponta para `src/bot/index.ts`, que é validado no pacote. O comando
   `BUILD` gera `dist/index.js` e `START` inicia esse bundle; a implantação deve
   executar o build antes de iniciar o bot.
3. Mantenha `data/` e `tokens/` em armazenamento persistente, com acesso
   restrito. Não compartilhe o mesmo diretório `tokens/` entre processos ou
   réplicas diferentes do bot: cada perfil Chromium só pode ser aberto por um
   processo de cada vez.
4. Dimensione a memória para o número de sessões WhatsApp simultâneas. Cada
   sessão usa Chromium; o valor de 512 MB pode ser insuficiente quando há mais
   de uma sessão ativa. A memória disponível depende do plano da hospedagem.
5. Inicie o serviço e acompanhe os logs para concluir o pareamento da conta
   administradora. Se o navegador reportar que o perfil está em uso, primeiro
   confirme que não há outro processo usando o mesmo armazenamento. Não remova
   arquivos de bloqueio enquanto o bot ou outra réplica estiver ativa.
6. Faça e teste backups de `data/` e `tokens/` antes de atualizações. Arquivos
   `backup-*.zip` locais são excluídos do Git e do pacote de deploy.

O arquivo `.discloudignore` exclui dependências locais, arquivos de build e
configurações locais. Ele usa nomes exatos (sem curingas) e não exclui `data/`
nem `tokens/`; revise o conteúdo do pacote e a política de armazenamento da
hospedagem antes de publicar dados operacionais.

## Limitações conhecidas

- A conexão depende do WhatsApp e do WPPConnect; mudanças no WhatsApp Web podem
  exigir atualização de dependências ou novo pareamento.
- Cada cliente usa uma sessão de navegador headless própria, consumindo memória
  adicional.
- Os arquivos JSON são adequados para uma implantação local simples, mas não
  oferecem as funcionalidades de concorrência, replicação e administração de
  um banco de dados multi-instância.
- O bot só processa comandos recebidos no chat consigo mesmo da sessão
  correspondente; mensagens de grupos não são comandos do painel.
- O comando `/entra` apenas apresenta convites; o cliente deve abrir o link e
  entrar no grupo no WhatsApp.
- Comandos como `/status` e `/procurargrupo` não estão implementados.

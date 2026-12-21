# divu-bot

To install dependencies:

```bash
bun install
```

To run:

```bash
bun run dev
```

## Cliente e pareamento

Não há um número WhatsApp separado para o bot. A conta em `adminNumber` é
pareada como sessão de controle; o administrador usa os comandos no chat
consigo mesmo. Cada cliente também pareia a própria conta e usa o painel no
chat consigo mesmo. O código oficial de pareamento é gerado pelo WPPConnect; a
key da aplicação é separada e serve apenas para ativar a licença.

Na primeira inicialização, pareie a conta do administrador com o código exibido
nos logs. Depois, no chat consigo mesmo, use:

```text
/cadastrarusuario NUMERO DIAS
/parear NUMERO
```

O bot envia o código oficial de pareamento ao administrador nesse chat. O cliente o insere
em **WhatsApp → Aparelhos conectados → Conectar aparelho → Conectar com número
de telefone**. Depois, no chat consigo mesmo, envia:

```text
/key KEY_RECEBIDA
```

A key é armazenada como hash e removida do cadastro após o primeiro uso. Para
emitir outra key, use `/gerarkey NUMERO`; para estender a validade, use
`/renovarusuario NUMERO DIAS`. A validade é contada desde o cadastro. Ao vencer,
comandos e envios são bloqueados, mas os arquivos de sessão são mantidos.
Se o host reiniciou enquanto uma licença estava vencida, use `/parear NUMERO`
depois de renovar para reconectar a sessão salva.
O comando `/reiniciar` encerra o processo atual; a hospedagem precisa estar
configurada para reiniciá-lo automaticamente.

Os dados de clientes ficam em `data/users.json`; grupos, modelos e configuração
de disparo ficam separados em `data/tenants/`. As sessões WhatsApp ficam em
`tokens/`. Faça backup e preserve essas pastas em cada implantação.

Cada cliente tem sua própria lista de grupos, modelos e fila de conteúdo. A fila
aceita textos com `/texto SUA MENSAGEM` e fotos enviadas com a legenda
`/foto SUA LEGENDA`. Use `/conteudo` para consultar e `/excluirconteudo NÚMERO`
para remover um item. `/disparar INTERVALO` envia a fila em rotação, começando
imediatamente; `/disparar NOME INTERVALO` mantém o envio de um modelo nomeado.

Os comandos atualmente implementados incluem `/menu`, `/listargrupos`,
`/listarmensagens`, `/cadastrargrupo`, `/editargrupo`, `/excluirgrupo`,
`/criarmensagem`, `/editarmensagem`, `/excluirmensagem`, `/disparar`,
`/intervalo`, `/parardisparo`, `/tempoapagar` e `/entra`. Outros comandos
mencionados na especificação, como `/status` e `/procurargrupo`, ainda não
existem neste código.

To type check:

```bash
bun x tsc --noEmit
```

## Hospedar na Discloud

O projeto já inclui `discloud.config` e `.discloudignore`.

1. Faça backup de `data/` e `tokens/`.
2. Envie o projeto e esses diretórios pelo painel da Discloud.
3. Use o `discloud.config`; o build executa `bun install && bun run build`.
4. Pareie a conta de administrador pelo código dos logs e confirme as sessões dos clientes.

Mantenha `data/` e `tokens/` no armazenamento persistente da hospedagem. Cada
sessão de cliente inicia seu próprio navegador headless e consome RAM adicional;
dimensione o plano de acordo com o número de clientes simultâneos.

This project was created using `bun init` in bun v1.5.0. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.

<p align="center">
  <img src="assets/brand/banner-readme.png" alt="VaiNaOrdem — entregas na ordem, sem volta à toa" width="100%">
</p>

<h1 align="center">VaiNaOrdem</h1>

<p align="center">
  <strong>Sua planilha vira rota. Você só entrega.</strong><br>
  VNO · entregas na ordem
</p>

<p align="center">
  <a href="https://sircht.github.io/vainaordem/"><strong>🚚 Usar agora</strong></a> ·
  <a href="https://github.com/Sircht/vainaordem/releases/latest"><strong>📱 Baixar APK Android</strong></a> ·
  <a href="https://www.instagram.com/vainaordem/"><strong>📸 Instagram @vainaordem</strong></a> ·
  <a href="https://sircht.github.io/vainaordem/links.html"><strong>🔗 Todos os links</strong></a>
</p>

<p align="center">
  <img alt="Web e PWA" src="https://img.shields.io/badge/web-PWA-5B2CBE">
  <img alt="Android" src="https://img.shields.io/badge/Android-app-3B1A7A">
  <img alt="Sem servidor" src="https://img.shields.io/badge/sem-servidor-A3E635">
  <img alt="Licença a definir" src="https://img.shields.io/badge/licen%C3%A7a-a%20definir-625D73">
</p>

O **VaiNaOrdem** importa a planilha de entregas (.xlsx/.csv), separa cada
apartamento, casa ou loja como um ponto próprio, otimiza a ordem das
paradas pelas ruas e manda você para o Google Maps ou Waze, parada por
parada. Sem voltar ao mesmo prédio depois, sem caçar pacote no baú.

<p align="center">
  <img src="assets/brand/mockup-app.png" alt="Tela do VaiNaOrdem com dados fictícios de exemplo" width="300">
</p>

## Como funciona

1. **Importe a planilha** — toque em *Importar planilha* ou arraste o
   arquivo para a tela. No Android, dá para abrir o .xlsx direto do
   WhatsApp ou dos Arquivos.
2. **Siga a ordem** — a rota é otimizada a partir da sua localização
   (ou do ponto fixo que você salvar). Cada apartamento é um ponto:
   *Stop 18A · Apto 204*, *Stop 18B · Apto 301*…
3. **Entregue e avance** — marque *Entregue* e o resto da rota é
   reotimizado da sua posição. No Android, um botão flutuante sobre o
   Maps/Waze faz isso sem voltar ao app.

## Recursos

- **Apartamento separado** — unidades do mesmo prédio ficam juntas na
  rota, uma depois da outra, sem navegar de novo para o mesmo portão.
- **Botão flutuante (Android)** — “Entregue → próxima” por cima do
  Maps/Waze.
- **Reotimização do GPS** a cada entrega ou pulo, com ponto de partida
  e chegada fixos (galpão, casa).
- **Tempo e ritmo** — média por ponto, pontos por hora e previsão de
  término numa linha só.
- **Ordem de carregamento** invertida e **impressão** da rota ou do
  carregamento, em impressora ou PDF, com caixinha para marcar à mão.
- **Problemas à vista** — linha sem coordenada ou endereço suspeito
  aparece numa lista de revisão, nunca some em silêncio.
- **Instalável (PWA)** — adicione à tela inicial e abra mesmo sem
  internet depois da primeira visita.

## Como usar

> 🔗 **Use agora:** https://sircht.github.io/vainaordem/

No celular, abra o link, importe a planilha e permita a localização.
Para instalar como app: menu do navegador → **Instalar app** /
**Adicionar à tela inicial**.

**Android (APK com botão flutuante):** baixe a versão mais recente em
[Releases](https://github.com/Sircht/vainaordem/releases/latest).

### Rodar localmente

Site estático puro, sem build:

```bash
python3 -m http.server 8000
# abra http://localhost:8000
```

> A geolocalização do navegador exige HTTPS ou `localhost`.

## Privacidade

A planilha **não sai do seu aparelho**. A leitura do arquivo, o
agrupamento e o progresso acontecem no navegador/app e ficam salvos só
nele. A única exceção são as **coordenadas das paradas**, enviadas ao
serviço público [OSRM](https://project-osrm.org/) para calcular as
distâncias pelas ruas — sem nomes, códigos ou endereços. Sem rede, o
app otimiza em linha reta e avisa na tela. Ao navegar, o destino vai
para o Google Maps ou Waze, como em qualquer app de mapas.

Em linguagem de LGPD: os dados da rota são tratados localmente, para a
finalidade de entregar, e você apaga tudo quando quiser em
**Ajustes → Apagar tudo**.

## Estrutura do projeto

```
index.html            tela do app
app.js                interface e fluxo
rota.js               importação, agrupamento e otimização
xlsx.full.min.js      leitura de .xlsx (SheetJS)
manifest.webmanifest  PWA instalável
sw.js                 cache para abrir offline
icons/                ícone Rota V
assets/brand/         banner, social preview e mockups
brand/IDENTIDADE.md   mini guia da marca
```

## Licença

A definir pelo autor. Até lá, todos os direitos reservados.

---

<p align="center">
  <img src="assets/brand/avatar.png" alt="Símbolo Rota V" width="64"><br>
  <strong>VaiNaOrdem</strong> · VNO · entregas na ordem
</p>

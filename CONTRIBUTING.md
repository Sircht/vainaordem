# Contribuindo

O VaiNaOrdem é um site estático puro (HTML/CSS/JS, sem build).
Para rodar: `python3 -m http.server 8000` e abra `http://localhost:8000`.

Antes de abrir um PR:

- Teste com uma planilha **fictícia** — nunca suba planilha real,
  endereços ou códigos de clientes.
- Mantenha a regra da casa: **nada poluído**. Elemento novo substitui
  um existente, sem duplicar informação.
- Mudou a lógica de rota/importação? Rode os testes e descreva o caso
  que você corrigiu (entrada → resultado esperado).

Ideias e bugs são bem-vindos nas Issues, com o passo a passo para
reproduzir.

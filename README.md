# JetX Analyzer

Dashboard local para análise histórica de multiplicadores JetX (ApostaTudo).

> **Release em vigor: `v1.1.0`** — auditada em pré-deploy (2026-08-31). RELEASE READY.

## Descrição
Ferramenta 100% local (HTML/CSS/JS vanilla + Chart.js). Os dados são fornecidos/importados pelo usuário e armazenados em `localStorage`. Não há conexão automática, scraping ou previsão.

## Funcionalidades
- KPIs (média, mediana, max/min, prob. 10x+, tendência)
- Gráficos: histórico (linha/barra/vela), distribuição, timing, candles por período
- Detecção de padrões, probabilidades, streaks, heatmap por hora
- Simulador de estratégia e gerenciamento de bankroll
- Filtros temporais (Todas, últimas N, 1h/6h/24h, personalizado) + badge `filtradas / total`
- Importação CSV (detecção automática de delimitador e cabeçalho)
- Exportação CSV (histórico completo/filtrado) e relatórios analíticos
- Volatilidade histórica (média/mediana/desvio/variância/CV/percentis + volatilidade móvel 10/25/50/100 + gráfico)
- Comparação A/B entre janelas + análise horária por hora do dia
- Autocorrelação descritiva (lags 5/10/20/30, banda ±1.96/√n)
- Undo da última ação (importação/lote/exclusão/limpeza) + toasts + confirmação de exclusão
- Persistência local (`jetx_rounds`, `jetx_rtp`, `jetxSettings`)

## Dados
Os rounds são objetos `{ value, time }` (`time` ISO UTC quando disponível). O array `rounds` é o histórico completo; `filteredRounds` é a visão filtrada — nunca é persistido, assim como o snapshot de Undo.

## Importação CSV
Formatos aceitos (cabeçalho opcional, detecção automática):
- `value` / `valor` / `multiplicador` — uma coluna
- `timestamp,value` / `time,value` / `timestamp;multiplicador`
- Decimal brasileiro (`2,50`) e internacional (`2.50`)
- Delimitadores: `,` `;` `tab` / espaços múltiplos
- Timestamps ISO ou `YYYY-MM-DD HH:mm:ss` (preservados como UTC)
- Timestamps inválidos: valor é mantido, timestamp descartado e contabilizado
- Duplicatas exatas (`time|value`) são contadas e exibidas, nunca removidas silenciosamente

## Limites
- Multiplicador mínimo: 1.00x — máximo: 25.000x (rejeitados com toast)
- Importação máxima: 10 MB por arquivo
- Validação centralizada: `parseCrashValue()` / `validateCrashValue()`

## Autocorrelação
Análise **exclusivamente descritiva** e histórica.

- Fórmula: `ACF(k) = Σ[(x_t−mean)(x_{t−k}−mean)] / Σ[(x_t−mean)²]` (média única da série, O(n·k))
- Variância zero → `Indefinida — variância zero` (não exibe NaN)
- Banda `±1.96/√n` é **referência aproximada**, não teste definitivo; assume condições que podem não valer para crashes
- Classificação descritiva: `|ACF|<0.10` muito baixa, `0.10–0.30` baixa, `0.30–0.50` moderada, `≥0.50` elevada
- Lag = distância entre rodadas, não intervalo de tempo
- Nota visível: *“Não representa previsão de resultados futuros.”*

## Distribuição de Retornos Logarítmicos
Análise **exclusivamente histórica e descritiva** da variação logarítmica entre multiplicadores consecutivos.

- Fórmula: `r_t = ln(x_t / x_(t-1))` para rodadas consecutivas filtradas (`x_t > 0`, `x_(t-1) > 0`)
- Métricas: quantidade, média, mediana, desvio-padrão populacional, min/max, percentis (P5/P25/P50/P75/P95), assimetria, proporção de retornos positivos/negativos/zero
- Visualização: histograma, tabela de faixas, resumo estatístico
- Filtros: reage ao filtro ativo via `filteredRounds` — nunca usa `rounds` completo para cálculo analítico
- Exportação: seção `RETORNOS_LOGARITMICOS` no relatório analítico (BOM UTF-8 + CRLF)
- Casos especiais: dados insuficientes exibem "Necessário: N retornos"; valores iguais resultam em retornos zero; sem NaN/Infinity
- **Não é previsão** — não prevê o próximo multiplicador, não gera sinais de aposta, não sugere estratégias

## Autocorrelação dos Retornos Logarítmicos
Análise **exclusivamente histórica e descritiva** da autocorrelação dos retornos logarítmicos consecutivos.

- Fórmula: `ACF(k) = Σ[(r_t−mean)(r_{t−k}−mean)] / Σ[(r_t−mean)²]` aplicada aos retornos `r_t = ln(x_t / x_{t-1})`
- Calculada sobre `filteredRounds` (retornos logarítmicos derivados dos multiplicadores filtrados)
- Lags 1 a 10 com banda de referência `±1.96/√n`
- Mesma classificação descritiva: `|ACF|<0.10` muito baixa, `0.10–0.30` baixa, `0.30–0.50` moderada, `≥0.50` elevada
- Toggle UI: "Multiplicadores" ↔ "Retornos Logarítmicos" no card de Autocorrelação
- Exportação CSV: seção `AUTOCORRELACAO_RETORNOS` no relatório analítico (BOM UTF-8 + CRLF)
- Casos especiais: dados insuficientes exibem "Necessário: N retornos"; variância zero → "Indefinida"
- **Não é previsão** — não prevê o próximo retorno, não gera sinais de aposta

## Execução
Abrir `index.html` diretamente no navegador (sem servidor necessário). Chart.js 4.4.4 via CDN + Google Fonts Inter/JetBrains Mono.

## Testes
Abrir `tests.html` no navegador.

- **~243 testes** esperados (209 originais + ~20 v1.1.0 + ~20 v1.2.0), **determinísticos nos resultados**: as assertivas são imunes a quaisquer valores gerados (usam propriedades invariantes, ex.: `high >= low`, máximos/mínimos conhecidos). `Math.random()` aparece apenas em *helpers* de fixture property-based — nunca em verificação exata de valor.
- **Limitação conhecida:** `tests.html` **espelha** (replica) as funções puras de `app.js`; não as importa diretamente. Alterações em `app.js` devem ser replicadas no arquivo de testes para manter a cobertura fiel. Sequências/streaks usam a mesma semântica em todas as áreas: baixa `< 2x`, alta `>= 3x` (valores `2x–3x` zeram ambas).

`tests.html` é ferramenta de desenvolvimento — não é referenciado por `index.html` e pode ser arquivado/excluído na release.

## Release
Versão atual: **`1.1.0`** (não há `package.json` no projeto).

### Auditoria pré-deploy (2026-08-31) — v1.1.0
- **Distribuição de Retornos Logarítmicos:** implementada com métricas, histograma e exportação CSV.
- **Autocorrelação dos Retornos Logarítmicos:** implementada com lags 1-10, toggle UI, exportação CSV.
- **Correções estruturais:** `calculateReturnMetrics`, `formatNumberSafe`, `sampleSizeLabel`, `calculateStreakMetrics`, `calculatePercentile` — duplicatas removidas e escopo corrigido.
- **UI:** card "Distribuição de Retornos" adicionado; toggle ACF "Multiplicadores" / "Retornos Logarítmicos".

### Auditoria pré-deploy (2026-08-30) — v1.0.0 corrigido
- **Alinhamento de streaks:** `updateStreaks()` (painel da UI) usava alta `>= 2x`; unificado com `calculateStreakMetrics()` / comparação / relatórios — alta `>= 3x`, valores `2x–3x` zeram ambas as sequências.
- **Persistência do agrupamento de velas:** adicionado `id="candleGroupBtns"` ao HTML para restaurar o tab ativo (5/15/30/60 min) após reload.
- **Hardening do download:** `downloadCsv()` agora anexa o link ao DOM, remove após o clique e libera o objeto URL (`revokeObjectURL`).
- **Título do `tests.html`** atualizado para refletir a cobertura real (B1-B5 + Prioridades 3-10 + Autocorrelação).

### Concluído sem ação
- 209 testes confirmados (README conferia com a contagem real).
- Sintaxe de `app.js` validada (`node --check`).
- Limitações documentadas: Chart.js 4.4.4 via CDN e Google Fonts são dependências externas; sem fallback offline (uso local).

## Licença
Uso local. Sem dependências além de Chart.js e Google Fonts.

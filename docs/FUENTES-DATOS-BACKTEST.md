# Fuentes de datos históricos para el backtest y cómo conseguirlas

Complemento de **F7b** (simulador y replay). Estas fuentes alimentan la tabla `candles_cache`.
Son datos de **velas (OHLCV)**, no backtests ya hechos: los resultados ajenos tienen sesgo de
selección y no sirven como evidencia de tu método.

> Las URL, comandos y límites de esta hoja se tomaron de la documentación pública consultada el
> 26/11/2026. Los límites de los planes gratuitos cambian: verifícalos antes de depender de ellos.
> Lo marcado como **(verificar)** no se comprobó directamente.

---

## 1. Resumen y recomendación

| Prioridad | Fuente | Cubre | Costo | Uso en el proyecto |
|---|---|---|---|---|
| **1** | Binance Vision | Cripto spot y futuros, todos los símbolos e intervalos | Gratis, sin clave | **Fuente principal del backtest** |
| 2 | CryptoDataDownload | Cripto, múltiples exchanges, 1d, 1h y 1m | Gratis (algunas granularidades piden cuenta gratuita) | Verificación cruzada |
| 3 | `/api/chart` de LinkCharts | Últimas ~1000 velas | Local | Datos recientes y prueba de coherencia con lo que ve el bot |
| 4 | Stooq, Tiingo, Twelve Data, Alpha Vantage, yfinance | Acciones, índices, FX | Gratis con límites | Solo si amplías más allá de cripto |
| — | Historiales de otros bots (copy trading) | Sin fuente estándar verificada | — | Ver sección 6 |

Si te quedas con cripto, **Binance Vision cubre todo** y las demás son opcionales.

---

## 2. Binance Vision (fuente principal)

**Qué es:** archivo público de datos de mercado de Binance, en archivos diarios y mensuales, sin
autenticación ni API key.

**Sitio:** `https://data.binance.vision` · **Repositorio oficial con scripts:**
`https://github.com/binance/binance-public-data`

### 2.1 Qué contiene

- Spot, futuros USD-M y futuros COIN-M.
- Tipos: velas (`klines`), operaciones (`trades`) y operaciones agregadas (`aggTrades`). Para esta
  etapa solo se necesitan **klines**.
- Intervalos de velas: `1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 6h, 8h, 12h, 1d, 3d, 1w, 1mo`.
- Los archivos diarios aparecen al día siguiente; los mensuales, a comienzos del mes siguiente.

### 2.2 Cómo conseguirlo

**Opción A · Descarga directa por URL (simple, sin dependencias).** Patrón mensual de velas spot:

```
https://data.binance.vision/data/spot/monthly/klines/<SIMBOLO>/<INTERVALO>/<SIMBOLO>-<INTERVALO>-<AAAA>-<MM>.zip
```

Ejemplo:

```bash
curl -s "https://data.binance.vision/data/spot/monthly/klines/BTCUSDT/1h/BTCUSDT-1h-2024-01.zip" -o BTCUSDT-1h-2024-01.zip
unzip BTCUSDT-1h-2024-01.zip
```

Para el mes en curso se usan los archivos diarios (`/data/spot/daily/klines/...`). **(verificar)**
el nombre exacto de la ruta diaria con el repositorio oficial antes de automatizarlo.

**Opción B · Scripts oficiales (Python).** En `binance-public-data/python`, el script
`download-kline.py` descarga velas mensuales y diarias de todos los símbolos e intervalos desde
2020-01-01. Argumentos relevantes: `-t` (tipo de mercado: `spot`, `um`, `cm`), `-skip-monthly`,
`-skip-daily`, `-c` (descargar también el archivo de checksum) y `-folder` (carpeta destino).
Ejecuta `python download-kline.py --help` para ver el resto (símbolos, intervalos, fechas).

**Opción C · Paquete `binance-vision` (Python 3.9+, de terceros, no afiliado a Binance).**
`pip install binance-vision` y una función `fetch_data(ticker, start_date, end_date, market,
data_type, interval)` que devuelve un DataFrame. Cómodo para explorar; para el proyecto es
preferible la opción A o B, que no dependen de un tercero.

### 2.3 Formato de cada archivo (velas)

CSV sin cabecera con 12 columnas: hora de apertura, apertura, máximo, mínimo, cierre, volumen,
hora de cierre, volumen en moneda de cotización, número de operaciones, volumen comprador (base),
volumen comprador (cotización) y un campo sin uso. **(verificar)** el orden contra el repositorio
oficial.

### 2.4 Cuidados al importar

1. **Marcas de tiempo.** Desde el 1 de enero de 2025, los datos spot usan **microsegundos** en
   lugar de milisegundos. El importador debe detectar la magnitud y normalizar a segundos epoch
   UTC, que es lo que usa el esquema.
2. **Integridad.** Descargar el archivo de checksum junto a cada zip y verificarlo antes de
   importar.
3. **Huegos.** Comprobar que no falten velas dentro del rango (cada intervalo debe encadenar con el
   siguiente). Registrar huecos en `risk_events` o en el reporte de importación; no rellenarlos en
   silencio.
4. **Mapeo de símbolos.** Binance cotiza en USDT (`BTCUSDT`) y LinkCharts usa `BTC-USD`. Son casi
   equivalentes pero no idénticos. Define una tabla de equivalencias y documenta la diferencia.
5. **Símbolos con historia cortada.** Verifica los 15 del universo; por ejemplo MATIC migró a POL
   y su serie podría estar incompleta.
6. **Dataset reproducible.** Guardar el hash del conjunto importado; cada simulación lo referencia
   en `sim_runs.result_hash`.
7. **Coherencia con LinkCharts.** Confirmar con `/api/providers` qué fuente usa LinkCharts para
   cripto y comparar un tramo reciente de `/api/chart` contra el mismo tramo de Binance Vision:
   las velas deben coincidir.

---

## 3. CryptoDataDownload (verificación cruzada)

- **Sitio:** `https://www.cryptodatadownload.com/data/`
- Archivo gratuito desde 2017, actualizado a diario a las 00:00 UTC, con 20 o más fuentes y más
  de 1.500 instrumentos, en CSV estándar. Temporalidades: 1d, 1h y 1m.
- No exige registro para descargar CSV; algunas granularidades pueden requerir una cuenta gratuita.
- Uso recomendado: comparar un tramo contra Binance Vision para detectar errores de datos. No
  mezclar ambas fuentes en una misma serie.
- Formato de columnas distinto al de Binance: necesita su propio parser. **(verificar)**

---

## 4. Acciones, índices y FX (solo si amplías el universo)

| Fuente | Límites y notas | Cómo obtenerla |
|---|---|---|
| **Stooq** | Datos diarios, semanales y mensuales de acciones, índices, ETF, FX y materias primas. Hoy pide una API key gratuita. Símbolos con sufijo (`spy.us`) | `https://stooq.com`, registrar la clave y descargar CSV |
| **Tiingo** | Gratis: unas 50 solicitudes por hora y 1.000 por día; histórico de cierre diario | `https://www.tiingo.com`, crear cuenta y token |
| **Twelve Data** | Gratis: 8 llamadas por minuto y 800 por día | `https://twelvedata.com`, crear cuenta y clave |
| **Alpha Vantage** | Gratis: 25 solicitudes por día | `https://www.alphavantage.com`, solicitar clave gratuita |
| **yfinance** | Librería no oficial que depende del sitio de Yahoo; se rompió tras su rediseño de febrero de 2025 y puede dar bloqueos por exceso de uso. Solo para prototipos | `pip install yfinance` |

Si incorporas acciones, el bot debe además manejar `marketOpen`, la moneda por símbolo (USD/INR),
lotes enteros y huecos por feriados. Esa es otra etapa de trabajo, no solo una fuente de datos.

---

## 5. Datos que ya tienes: LinkCharts

- `GET /api/chart?symbol=BTC-USD&interval=1h` devuelve unas 1000 velas y no acepta `from`, `to`
  ni `range`; la ventana se desliza en cada llamada.
- Sirve para dos cosas: datos recientes y la prueba de coherencia del punto 7 de la sección 2.4.
- Para acumular historia propia desde hoy, el bot puede guardar cada ventana que descarga en
  `candles_cache`. Así se conserva lo que luego sale de la ventana.

---

## 6. Señales de otros bots (copy trading)

No hay una fuente pública estándar verificada con la marca `published_at` que exige F7b (momento
en que la señal fue pública). Casi todos los historiales publicados traen solo la hora de
ejecución, y esos registros quedan como `executed_only`: sirven para explorar, no para validar.

**Plan sugerido:**

1. Usar **variantes de tu propia estrategia como fuentes externas simuladas** para validar el
   importador, el modelo de retraso y el reporte "reportado vs. copiado".
2. Cuando consigas una fuente real, exigir fechas de entrada y salida, precios, tamaño y costos,
   y la marca de publicación.
3. Evaluar cada fuente por separado y registrar cuántas se probaron.

---

## 7. Nueva tarea para F7b: S1b · Importador de datos históricos (3 a 4 h)

**Objetivo:** cargar a `candles_cache` el historial de Binance Vision de forma reproducible y
verificada.

**Tareas**

- Script de descarga que arme las URL por símbolo, intervalo y mes, con reintentos y tope de
  concurrencia (el host es un servidor de archivos compartido: no saturarlo).
- Verificación de checksum antes de importar.
- Parser de velas con normalización de timestamps (milisegundos y microsegundos) a segundos UTC.
- Detección de huecos y duplicados; importación idempotente (clave `symbol, interval, time`).
- Tabla de equivalencias de símbolos (`BTC-USD` ↔ `BTCUSDT`) y registro de la fuente en
  `candles_cache.source`.
- Hash del dataset por rango y universo.

**Criterios de aceptación**

- [ ] Importar dos veces el mismo mes no duplica filas (test).
- [ ] Un archivo con checksum alterado se rechaza (test).
- [ ] Un archivo con timestamps en microsegundos produce las mismas fechas que uno en milisegundos
  (test).
- [ ] Un hueco en la serie se detecta y se informa sin rellenarse (test).
- [ ] Un tramo reciente de `/api/chart` coincide con el mismo tramo importado, dentro de
  tolerancia definida.
- [ ] Cada simulación registra el hash del dataset que usó.

---

## 8. Efecto sobre la decisión D3 (timeframe)

Con historia de varios años también en 60m, desaparece el argumento de que el diario daba un
backtest más sólido por tener más historia. Sigue en pie el **costo relativo por trade**: con los
costos actuales, el ida y vuelta pesa del orden de 0,18 R en 60m frente a 0,02 R en diario
(cálculo orientativo). La recomendación es correr el backtest en ambos timeframes con costos
reales y decidir con los resultados, aplicando walk-forward y contando cuántas variantes se
probaron.

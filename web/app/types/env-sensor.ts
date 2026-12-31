/** 環境センサー端末 1 台と最新の測定 (worker `env-sensor` の `Alc.devices`)。時刻は epoch ms */
export interface EnvSensorDevice {
  id: string
  name: string
  version: string | null
  last_seen_at: number | null
  /** 最後に入れた Wi-Fi と、その結果 */
  wifi_ssid: string | null
  wifi_state: 'pending' | 'ok' | 'failed' | 'expired' | null
  wifi_at: number | null
  recorded_at: number | null
  temperature_c: number | null
  humidity_pct: number | null
  pressure_hpa: number | null
}

/** 端末へ渡す次の Wi-Fi (USB の `ENV WIFI` にそのまま渡す形) */
export interface EnvWifiOffer {
  rev: number
  wifi: { ssid: string, password: string }
}

/** 端末から見える Wi-Fi 1 つ (`WIFI SCAN`。2.4GHz だけ・強い順) */
export interface EnvWifiNetwork {
  ssid: string
  rssi: number
  auth: boolean
}

/** 端末が試した結果 (`EVT ENV_WIFI rev=<番号> ok=<0|1>`) */
export interface EnvWifiResult {
  rev: number
  ok: boolean
}

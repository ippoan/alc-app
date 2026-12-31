/** 環境センサー端末 1 台と最新の測定 (worker `env-sensor` の `Alc.devices`)。時刻は epoch ms */
export interface EnvSensorDevice {
  id: string
  name: string
  version: string | null
  /** Wi-Fi での更新: 指示して待っている / 3 回配っても新しい版にならなかった / 指示なし・済み */
  update: 'sending' | 'failed' | null
  /** 更新を配った回数 (3 回まで) */
  ota_offers: number
  /** 更新中の % (端末が報告したときだけ) と、直近の失敗の理由 */
  ota_percent: number | null
  ota_error: string | null
  last_seen_at: number | null
  /** 最後に入れた Wi-Fi と、その結果 */
  wifi_ssid: string | null
  wifi_state: 'pending' | 'ok' | 'failed' | 'expired' | null
  wifi_at: number | null
  recorded_at: number | null
  temperature_c: number | null
  humidity_pct: number | null
  pressure_hpa: number | null
  /** いま付いているセンサー (ENV III) の個体。古い版の端末は null */
  sensor_id: string | null
  /** そのセンサーを校正した時刻。まだなら null (差し替えた・新しい端末) */
  calibrated_at: number | null
}

/** 履歴の 1 点: 時刻 (epoch ms)・温度・湿度・気圧 (校正済み) */
export type EnvHistoryRow = [number, number | null, number | null, number | null]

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

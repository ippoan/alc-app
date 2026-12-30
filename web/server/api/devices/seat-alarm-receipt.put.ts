// 席の警報が携帯に届いた・「止める」を押した、の知らせ (AlcoholChecker の device JWT)。
// auth-worker の `/device-data-proxy` 経由で alc-devices へ渡す (Refs ippoan/alc-app#1340)。
export default createDeviceProxyHandler('/api/devices/seat-alarm-receipt')

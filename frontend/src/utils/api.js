const BASE_URL = import.meta.env.VITE_API_URL || '/api';

class ApiClient {
  constructor() {
    this.token = localStorage.getItem('parknet_token');
  }

  setToken(token) {
    this.token = token;
    if (token) localStorage.setItem('parknet_token', token);
    else localStorage.removeItem('parknet_token');
  }

  getToken() {
    return this.token || localStorage.getItem('parknet_token');
  }

  async request(method, path, body = null, { timeout = 30000 } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    const token = this.getToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    const opts = { method, headers, signal: controller.signal };
    if (body) opts.body = JSON.stringify(body);

    let res;
    try {
      res = await fetch(`${BASE_URL}${path}`, opts);
    } catch (err) {
      clearTimeout(timeoutId);
      if (err.name === 'AbortError') {
        throw new Error('Istek zaman asimina ugradi. Lutfen tekrar deneyin.');
      }
      throw new Error('Sunucuya baglanilamiyor. Internet baglantinizi kontrol edin.');
    } finally {
      clearTimeout(timeoutId);
    }

    if (res.status === 401 && !path.startsWith('/auth/login')) {
      this.setToken(null);
      window.location.href = '/login';
      throw new Error('Oturum süresi doldu');
    }

    const data = await res.json();
    if (!res.ok) {
      const err = new Error(data.error || 'İstek başarısız');
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  get(path) { return this.request('GET', path); }
  post(path, body) { return this.request('POST', path, body); }
  put(path, body) { return this.request('PUT', path, body); }
  del(path) { return this.request('DELETE', path); }

  async upload(path, formData) {
    const token = this.getToken();
    const headers = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch(`${BASE_URL}${path}`, { method: 'POST', headers, body: formData });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  // Auth
  async login(email, password) {
    const data = await this.post('/auth/login', { email, password });
    // OTP kapalıysa direkt token döner
    if (data.token) this.setToken(data.token);
    return data;
  }

  async verifyOtp(tempToken, code) {
    const data = await this.post('/auth/verify-otp', { tempToken, code });
    if (data.token) this.setToken(data.token);
    return data;
  }

  async resendOtp(tempToken) {
    return this.post('/auth/resend-otp', { tempToken });
  }

  logout() {
    this.setToken(null);
    window.location.href = '/login';
  }

  // Dashboard
  getStats() { return this.get('/dashboard/stats'); }
  getHourly() { return this.get('/dashboard/hourly'); }

  // Branches
  getBranches() { return this.get('/branches'); }
  createBranch(data) { return this.post('/branches', data); }
  updateBranch(id, data) { return this.put(`/branches/${id}`, data); }
  deleteBranch(id) { return this.del(`/branches/${id}`); }
  getBranchStats(id) { return this.get(`/branches/${id}/stats`); }

  // Vehicles
  getActiveVehicles(branchId) { return this.get(`/vehicles${branchId ? `?branchId=${branchId}` : ''}`); }
  getVehicleLogs(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/vehicles/logs?${qs}`);
  }
  vehicleEntry(data) { return this.post('/vehicles/entry', data); }
  deleteVehicleLog(id) { return this.del(`/vehicles/${id}`); }
  // data: { vehicleLogId } veya { branchId, plateNumber }
  vehicleExit(data) { return this.post('/vehicles/exit', data); }
  searchPlate(plate) { return this.get(`/vehicles/search?plate=${encodeURIComponent(plate)}`); }
  editPlate(vehicleLogId, newPlateNumber) { return this.put('/vehicles/edit-plate', { vehicleLogId, newPlateNumber }); }

  // System Logs
  getLogs(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/logs?${qs}`);
  }

  // Users (Admin)
  getUsers() { return this.get('/auth/users'); }
  registerUser(data) { return this.post('/auth/register', data); }
  updateUser(id, data) { return this.put(`/auth/users/${id}`, data); }
  deleteUser(id) { return this.del(`/auth/users/${id}`); }

  // Free Plates
  getFreePlates(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/free-plates?${qs}`);
  }
  createFreePlate(data) { return this.post('/free-plates', data); }
  updateFreePlate(id, data) { return this.put(`/free-plates/${id}`, data); }
  syncFreePlatesFromService() { return this.request('POST', '/free-plates/sync-service', {}, { timeout: 60000 }); }
  deleteFreePlate(id) { return this.del(`/free-plates/${id}`); }
  // Excel / PDF çıktısı (firma + daire başkanlığı/müdürlük bazında). format: 'xlsx' | 'pdf'
  async exportFreePlates(format, params = {}) {
    const q = new URLSearchParams({ format });
    Object.entries(params).forEach(([k, v]) => { if (v) q.set(k, v); });
    q.set('_t', Date.now());
    const res = await fetch(`${BASE_URL}/free-plates/export?${q.toString()}`, {
      headers: { 'Authorization': `Bearer ${this.getToken()}` },
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(format === 'pdf' ? 'PDF oluşturulamadı' : 'Excel indirme başarısız');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const m = (res.headers.get('content-disposition') || '').match(/filename="?([^"]+)"?/);
    a.download = m ? m[1] : `Izinli_Plakalar.${format}`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }
  getFreePlateServiceOptions() { return this.get('/free-plates/service-options'); }
  getFreePlateServiceInfo() { return this.get('/free-plates/service-info'); }
  getServiceVehicles(refresh = false) { return this.get(`/free-plates/service-vehicles${refresh ? '?refresh=1' : ''}`); }
  addFreePlatesFromService(externalIds) { return this.post('/free-plates/from-service', { externalIds }); }
  bulkImportFreePlates(file, branchId) {
    const fd = new FormData();
    fd.append('file', file);
    if (branchId) fd.append('branchId', branchId);
    return this.upload('/free-plates/bulk-import', fd);
  }

  // Kurumlar & Şirketler (kademeli: kurum → şirket)
  getInstitutions(withCompanies = false) {
    return this.get(`/institutions${withCompanies ? '?withCompanies=1' : ''}`);
  }
  getCompanies(institutionId) { return this.get(`/institutions/${institutionId}/companies`); }
  createInstitution(data) { return this.post('/institutions', data); }
  updateInstitution(id, data) { return this.put(`/institutions/${id}`, data); }
  deleteInstitution(id) { return this.del(`/institutions/${id}`); }
  createCompany(institutionId, data) { return this.post(`/institutions/${institutionId}/companies`, data); }
  updateCompany(companyId, data) { return this.put(`/institutions/companies/${companyId}`, data); }
  deleteCompany(companyId) { return this.del(`/institutions/companies/${companyId}`); }

  // Geçiş Raporu (tarih aralığı + Excel export)
  getPassageReport(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/vehicles/report?${qs}`);
  }
  async exportPassageReport(params = {}) {
    const q = new URLSearchParams();
    if (params.branchId) q.set('branchId', params.branchId);
    if (params.startDate) q.set('startDate', params.startDate);
    if (params.endDate) q.set('endDate', params.endDate);
    if (params.plate) q.set('plate', params.plate);
    if (params.status) q.set('status', params.status);
    q.set('_t', Date.now());
    const token = this.getToken();
    const res = await fetch(`${BASE_URL}/vehicles/report/export?${q.toString()}`, {
      headers: { 'Authorization': `Bearer ${token}` },
      cache: 'no-store',
    });
    if (!res.ok) throw new Error('Excel indirme başarısız');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const cd = res.headers.get('content-disposition') || '';
    const m = cd.match(/filename="?([^"]+)"?/);
    a.download = m ? m[1] : 'Gecis_Raporu.xlsx';
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }

  // Blacklist
  getBlacklist(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.get(`/blacklist?${qs}`);
  }
  createBlacklistEntry(data) { return this.post('/blacklist', data); }
  updateBlacklistEntry(id, data) { return this.put(`/blacklist/${id}`, data); }
  deleteBlacklistEntry(id) { return this.del(`/blacklist/${id}`); }
  bulkImportBlacklist(file, branchId) {
    const fd = new FormData();
    fd.append('file', file);
    if (branchId) fd.append('branchId', branchId);
    return this.upload('/blacklist/bulk-import', fd);
  }
  // Gates
  getGates(branchId) { return this.get(`/gates${branchId ? `?branchId=${branchId}` : ''}`); }
  createGate(data) { return this.post('/gates', data); }
  updateGate(id, data) { return this.put(`/gates/${id}`, data); }
  deleteGate(id) { return this.del(`/gates/${id}`); }

  // Hikvision
  getCameras() { return this.get('/hikvision/cameras'); }
  createCamera(data) { return this.post('/hikvision/cameras', data); }
  updateCamera(id, data) { return this.put(`/hikvision/cameras/${id}`, data); }
  testCamera(id) { return this.post(`/hikvision/cameras/${id}/test`); }
  testCameraPush(id, serverIp) { return this.post(`/hikvision/cameras/${id}/test-push`, { serverIp }); }
  syncWhitelist(id) { return this.post(`/hikvision/cameras/${id}/sync-whitelist`); }
  openBarrier(id) { return this.post(`/hikvision/cameras/${id}/open-barrier`); }
  closeBarrier(id) { return this.post(`/hikvision/cameras/${id}/close-barrier`); }
  getCameraSnapshotUrl(cameraId) {
    const token = this.getToken();
    return `${BASE_URL}/hikvision/cameras/${cameraId}/snapshot?token=${encodeURIComponent(token)}&t=${Date.now()}`;
  }
  getCameraStreamUrl(cameraId, channel = 102) {
    // Kanal 102 varsayılan — MJPEG codec için ayrılmış alt akış
    const token = this.getToken();
    return `${BASE_URL}/hikvision/cameras/${cameraId}/stream?token=${encodeURIComponent(token)}&channel=${channel}`;
  }
}

export const api = new ApiClient();
export default api;

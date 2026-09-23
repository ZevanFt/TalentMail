const API_BASE = '/api'

interface ApiResponse<T> {
  status: string
  data: T
}

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH'

export const useApi = () => {
  const token = useCookie('token')
  const router = useRouter()

  const api = async <T>(url: string, method: HttpMethod = 'GET', body?: any): Promise<T> => {
    try {
      // 30 秒超时，防止无限等待
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 30000)

      try {
        return await $fetch<T>(`${API_BASE}${url}`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            ...(token.value ? { Authorization: `Bearer ${token.value}` } : {})
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        })
      } finally {
        clearTimeout(timeoutId)
      }
    } catch (error: any) {
      // 处理超时
      if (error?.name === 'AbortError') {
        error._isNetworkError = true
        error._friendlyMessage = '请求超时，请检查网络后重试'
        throw error
      }

      // 处理 401 未授权错误 - Token 失效
      // 注意：未登录时对受限接口的 401（如 /billing/subscription）只是「没带票」，
      // 不是会话过期；若在这里清 token/跳登录，会把刚完成的 SSO 会话误杀。
      if (error?.response?.status === 401 || error?.statusCode === 401) {
        const hadToken = !!token.value
        if (hadToken) {
          token.value = null
          if (import.meta.client) {
            const toast = useToast()
            toast.warning('登录已过期，请重新登录')
            const returnUrl = router.currentRoute.value.fullPath
            router.push(returnUrl !== '/login' ? `/login?redirect=${encodeURIComponent(returnUrl)}` : '/login')
          }
        }
      }

      // 为网络错误添加友好提示字段
      if (!error?.response && !error?.statusCode) {
        // 无 HTTP 响应 → 网络层失败（断网 / DNS / 超时等）
        error._isNetworkError = true
        error._friendlyMessage = '网络连接失败，请检查网络后重试'
      } else if (error?.statusCode >= 500) {
        error._friendlyMessage = '服务器出错，请稍后重试'
      } else if (error?.statusCode === 429) {
        error._friendlyMessage = '请求过于频繁，请稍后重试'
      }

      // 重新抛出错误，让调用方可以处理
      throw error
    }
  }

  // Auth
  interface LoginResponse {
    access_token?: string
    refresh_token?: string
    token_type?: string
    requires_2fa?: boolean
    temp_token?: string
    message?: string
  }
  
  const login = async (email: string, password: string): Promise<LoginResponse> => {
    const formData = new URLSearchParams()
    formData.append('username', email)
    formData.append('password', password)

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 30000)

    try {
      const res = await $fetch<LoginResponse>(`${API_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formData.toString(),
        signal: controller.signal,
      })

      // 如果不需要 2FA，直接保存 token
      if (res.access_token && !res.requires_2fa) {
        token.value = res.access_token
      }

      return res
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        error._friendlyMessage = '登录请求超时，请检查网络后重试'
      }
      throw error
    } finally {
      clearTimeout(timeoutId)
    }
  }

  const login2FA = async (tempToken: string, code: string) => {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 30000)

    try {
      const res = await $fetch<{ access_token: string; refresh_token: string; token_type: string }>(`${API_BASE}/auth/login-2fa`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ temp_token: tempToken, code }),
        signal: controller.signal,
      })
      token.value = res.access_token
      return res
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        error._friendlyMessage = '验证请求超时，请检查网络后重试'
      }
      throw error
    } finally {
      clearTimeout(timeoutId)
    }
  }

  const logout = () => {
    token.value = null
  }

  // SSO APIs
  const getSSOStatus = () => $fetch<{ enabled: boolean; auth_center_url: string | null; client_id: string | null }>(`${API_BASE}/auth/sso/status`)
  const getRegistrationPolicy = () => $fetch<{ require_invite_code: boolean; require_verification: boolean }>(`${API_BASE}/auth/registration-policy`)
  const getSSOLoginUrl = (mode: 'login' | 'bind' = 'login') =>
    $fetch<{ redirect_url: string }>(`${API_BASE}/auth/sso/login?mode=${mode}`)
  const ssoCallback = async (code: string, state?: string) => {
    const res = await $fetch<{ access_token: string; refresh_token: string; token_type: string; user: any }>(`${API_BASE}/auth/sso/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, state }),
    })
    token.value = res.access_token
    return res
  }
  /** 已登录态关联认证中心（不更换当前会话） */
  const ssoBind = (code: string, state?: string) =>
    api<{ bound: boolean; sso_user_id: string; sso_username: string; email: string }>(
      '/auth/sso/bind',
      'POST',
      { code, state, mode: 'bind' },
    )

  // Folders
  const getFolders = () => api<ApiResponse<any[]>>('/folders')
  const createFolder = (data: { name: string; parent_id?: number }) => api<any>('/folders', 'POST', data)
  const updateFolder = (folderId: number, data: { name: string }) => api<any>(`/folders/${folderId}`, 'PUT', data)
  const deleteFolder = (folderId: number) => api<any>(`/folders/${folderId}`, 'DELETE')

  // Emails
  const getEmails = (folderId: number, page = 1, limit = 50, isRead?: boolean, isStarred?: boolean) => {
    let url = `/emails?folder_id=${folderId}&page=${page}&limit=${limit}`
    if (isRead !== undefined) url += `&is_read=${isRead}`
    if (isStarred !== undefined) url += `&is_starred=${isStarred}`
    return api<ApiResponse<{ items: any[]; total: number }>>(url)
  }

  const getEmail = (id: number) => api<ApiResponse<any>>(`/emails/${id}`)
  const getEmailThread = (id: number) => api<{ thread_id: string | null; data: { id: number; subject: string; sender: string; snippet: string; received_at: string; is_read: boolean }[] }>(`/emails/${id}/thread`)

  const sendEmail = (data: { to: string; cc?: string; subject: string; body_text?: string; body_html?: string; reply_to_id?: number; is_tracked?: boolean; attachment_ids?: number[] }) => {
    // 将逗号分隔的收件人转换为 EmailRecipient 数组
    const toRecipients = data.to.split(',').filter(e => e.trim()).map(email => ({ email: email.trim() }))
    const ccRecipients = data.cc ? data.cc.split(',').filter(e => e.trim()).map(email => ({ email: email.trim() })) : []
    return api<any>('/emails/send', 'POST', {
      to: toRecipients,
      cc: ccRecipients,
      subject: data.subject,
      body_text: data.body_text,
      body_html: data.body_html || '',
      reply_to_id: data.reply_to_id,
      is_tracked: data.is_tracked || false,
      attachment_ids: data.attachment_ids || []
    })
  }

  const syncEmails = () => api<ApiResponse<{ new_emails: number }>>('/emails/sync', 'POST')

  const markEmailRead = (id: number, isRead: boolean) =>
    api<ApiResponse<{ id: number; is_read: boolean }>>(`/emails/${id}/read?is_read=${isRead}`, 'PATCH')

  const deleteEmail = (id: number) =>
    api<ApiResponse<{ id: number }>>(`/emails/${id}`, 'DELETE')

  const markEmailStarred = (id: number, isStarred: boolean) =>
    api<ApiResponse<{ id: number; is_starred: boolean }>>(`/emails/${id}/star?is_starred=${isStarred}`, 'PATCH')

  const snoozeEmail = (id: number, snoozeUntil: string | null) => {
    const url = snoozeUntil ? `/emails/${id}/snooze?snooze_until=${encodeURIComponent(snoozeUntil)}` : `/emails/${id}/snooze`
    return api<ApiResponse<{ id: number; snoozed_until: string | null }>>(url, 'PATCH')
  }

  const getAllEmails = (page = 1, limit = 50, isRead?: boolean, isStarred?: boolean, inboxOnly = false) => {
    let url = `/emails/all?page=${page}&limit=${limit}`
    if (isRead !== undefined) url += `&is_read=${isRead}`
    if (isStarred !== undefined) url += `&is_starred=${isStarred}`
    if (inboxOnly) url += `&inbox_only=true`
    return api<ApiResponse<{ items: any[]; total: number }>>(url)
  }

  const getSnoozedEmails = (page = 1, limit = 50) =>
    api<ApiResponse<{ items: any[]; total: number }>>(`/emails/snoozed?page=${page}&limit=${limit}`)

  const searchEmails = (q: string, page = 1, limit = 50, filters?: {
    sender?: string; recipient?: string; date_from?: string; date_to?: string;
    has_attachment?: boolean; is_starred?: boolean; is_read?: boolean; folder_id?: number;
  }) => {
    const params = new URLSearchParams({ q, page: String(page), limit: String(limit) })
    if (filters) {
      if (filters.sender) params.set('sender', filters.sender)
      if (filters.recipient) params.set('recipient', filters.recipient)
      if (filters.date_from) params.set('date_from', filters.date_from)
      if (filters.date_to) params.set('date_to', filters.date_to)
      if (filters.has_attachment !== undefined) params.set('has_attachment', String(filters.has_attachment))
      if (filters.is_starred !== undefined) params.set('is_starred', String(filters.is_starred))
      if (filters.is_read !== undefined) params.set('is_read', String(filters.is_read))
      if (filters.folder_id) params.set('folder_id', String(filters.folder_id))
    }
    return api<ApiResponse<{ items: any[]; total: number }>>(`/emails/search?${params}`)
  }

  const getTrackingStats = (emailId: number) =>
    api<ApiResponse<any>>(`/track/stats/${emailId}`)

  const resendEmail = (emailId: number) =>
    api<ApiResponse<any>>(`/emails/${emailId}/resend`, 'POST')

  // Bulk Email Operations (批量操作)
  interface BulkActionResult {
    status: string
    success_count: number
    failed_count: number
    failed_ids: number[]
  }
  interface BulkMoveRequest {
    email_ids: number[]
    folder_id: number
  }
  const bulkMarkRead = (emailIds: number[], isRead: boolean) =>
    api<BulkActionResult>(`/emails/bulk/read?is_read=${isRead}`, 'POST', { email_ids: emailIds })
  const bulkMarkStarred = (emailIds: number[], isStarred: boolean) =>
    api<BulkActionResult>(`/emails/bulk/star?is_starred=${isStarred}`, 'POST', { email_ids: emailIds })
  const bulkMoveEmails = (emailIds: number[], targetFolderId: number) =>
    api<BulkActionResult>('/emails/bulk/move', 'POST', { email_ids: emailIds, folder_id: targetFolderId })
  const bulkDeleteEmails = (emailIds: number[]) =>
    api<BulkActionResult>('/emails/bulk/delete', 'POST', { email_ids: emailIds })
  const bulkArchiveEmails = (emailIds: number[]) =>
    api<BulkActionResult>('/emails/bulk/archive', 'POST', { email_ids: emailIds })

  // Spam Management APIs (垃圾邮件管理)
  interface TrustedSender {
    id: number
    email: string
    sender_type: string
    note: string | null
    created_at: string | null
  }
  const getWhitelist = async () => {
    const res = await api<{ items: TrustedSender[]; total: number }>('/spam/whitelist')
    return res.items
  }
  const addToWhitelist = (email: string, note?: string) =>
    api<TrustedSender>('/spam/whitelist', 'POST', { email, note })
  const removeFromWhitelist = (id: number) => api<any>(`/spam/whitelist/${id}`, 'DELETE')

  const markAsSpam = (emailIds: number[]) =>
    api<BulkActionResult>('/spam/mark-spam', 'POST', { email_ids: emailIds })
  const markAsNotSpam = (emailIds: number[]) =>
    api<BulkActionResult>('/spam/mark-not-spam', 'POST', { email_ids: emailIds })

  // User APIs
  const getMe = () => api<any>('/users/me')

  // 当前用户的认证中心绑定状态与认证中心侧 MFA(TOTP) 开启状态
  const getMySsoStatus = () => api<{ sso_bound: boolean; auth_center_url: string | null; mfa_enabled: boolean; auth_center_session_active: boolean; display_name: string | null }>('/auth/sso/my-status')
  
  const updateMe = (data: {
    display_name?: string
    avatar_url?: string
    theme?: string
    enable_desktop_notifications?: boolean
    enable_sound_notifications?: boolean
    enable_pool_notifications?: boolean
    auto_reply_enabled?: boolean
    auto_reply_start_date?: string | null
    auto_reply_end_date?: string | null
    auto_reply_message?: string | null
    spam_filter_level?: string
    block_external_images?: boolean
    auto_clean_trash?: boolean
    auto_archive_old?: boolean
  }) => api<any>('/users/me', 'PATCH', data)
  
  const changePassword = (currentPassword: string, newPassword: string) =>
    api<any>('/users/me/password', 'POST', { current_password: currentPassword, new_password: newPassword })

  // App passwords (CalDAV)
  interface AppPasswordItem { id: number; name: string; prefix: string; last_used_at?: string | null; created_at?: string | null }
  const listAppPasswords = () => api<AppPasswordItem[]>('/app-passwords/')
  const createAppPassword = (name: string) =>
    api<{ password: string; item: AppPasswordItem }>('/app-passwords/', 'POST', { name })
  const revokeAppPassword = (id: number) => api<any>(`/app-passwords/${id}`, 'DELETE')

  const getStorageStats = () =>
    api<{ storage_used_bytes: number; storage_limit_bytes: number; email_count: number; email_bytes: number }>('/users/me/storage')

  // Invite APIs (admin only)
  const getInviteCodes = async () => {
    const res = await api<{ items: any[]; total: number }>('/invite/')
    return res.items
  }
  
  const createInviteCode = (maxUses: number = 1, expiresDays?: number) =>
    api<any>('/invite/', 'POST', { max_uses: maxUses, expires_days: expiresDays })
  
  const deleteInviteCode = (id: number) =>
    api<any>(`/invite/${id}`, 'DELETE')
  
  const getInviteCodeUsages = (id: number) =>
    api<Array<{ id: number; user_email: string; used_at: string }>>(`/invite/${id}/usages`)

  // Admin User APIs
  const getUsers = (q?: string, page = 1, limit = 20) => {
    let url = `/users/admin/list?page=${page}&limit=${limit}`
    if (q) url += `&q=${encodeURIComponent(q)}`
    return api<{ items: any[]; total: number }>(url)
  }
  
  const updateUserPermissions = (userId: number, data: { role?: string; pool_enabled?: boolean; plan_id?: number; subscription_days?: number }) =>
    api<any>(`/users/admin/${userId}/permissions`, 'PATCH', data)
  
  const adminCreateUser = (data: { email_prefix: string; password: string; display_name?: string; role?: string; pool_enabled?: boolean; plan_id?: number; subscription_days?: number }) =>
    api<{ status: string; user: any }>('/users/admin/create', 'POST', data)
  
  const adminDeleteUser = (userId: number) =>
    api<any>(`/users/admin/${userId}`, 'DELETE')

  // Pool APIs (临时邮箱)
  const getPoolMailboxes = (page = 1, limit = 20) =>
    api<{ items: any[]; total: number }>(`/pool/?page=${page}&limit=${limit}`)
  
  const createPoolMailbox = (data: { prefix?: string; purpose?: string; auto_verify_codes?: boolean }) =>
    api<any>('/pool/', 'POST', data)
  
  const deletePoolMailbox = (id: number) =>
    api<any>(`/pool/${id}`, 'DELETE')
  
  const getPoolMailboxEmails = (mailboxId: number, page = 1, limit = 20) =>
    api<{ items: any[]; total: number }>(`/pool/${mailboxId}/emails?page=${page}&limit=${limit}`)
  
  const getPoolStats = () =>
    api<{ total_mailboxes: number; active_mailboxes: number; recoverable_mailboxes: number; total_emails: number; unread_emails: number; today_emails: number; recent_emails: Array<{ id: number; mailbox: string; sender: string; subject: string; received_at: string | null }> }>('/pool/stats')
  
  const getPoolActivityLogs = (page = 1, limit = 20) =>
    api<{ items: Array<{ id: number; action: string; mailbox_email: string; details: string | null; created_at: string | null }>; total: number }>(`/pool/activity?page=${page}&limit=${limit}`)
  
  const markPoolEmailRead = (emailId: number) =>
    api<any>(`/emails/${emailId}/read?is_read=true`, 'PATCH')

  const extendPoolMailbox = (id: number) =>
    api<any>(`/pool/${id}/extend`, 'POST')
  
  const restorePoolMailbox = (id: number) =>
    api<any>(`/pool/${id}/restore`, 'POST')

  const getPoolAdminSettings = () =>
    api<{
      cleanup_enabled: boolean
      ttl_hours: number
      recoverable_days: number
      cleanup_interval_hours: number
      cleanup_batch_size: number
      delete_emails_on_purge: boolean
      last_cleanup_at: string | null
      last_cleanup_count: number
    }>('/pool/admin/settings')

  const updatePoolAdminSettings = (data: {
    cleanup_enabled?: boolean
    ttl_hours?: number
    recoverable_days?: number
    cleanup_interval_hours?: number
    cleanup_batch_size?: number
    delete_emails_on_purge?: boolean
  }) => api<any>('/pool/admin/settings', 'PATCH', data)

  const runPoolAdminCleanup = () =>
    api<{ expired_count: number; purged_count: number; cleanup_ran: boolean }>('/pool/admin/cleanup/run', 'POST')

  // Draft APIs
  const saveDraft = (data: { to?: string; cc?: string; subject?: string; body_text?: string }) =>
    api<{ status: string; data: { id: number } }>('/emails/drafts', 'POST', data)
  
  const updateDraft = (id: number, data: { to?: string; cc?: string; subject?: string; body_text?: string }) =>
    api<{ status: string; data: { id: number } }>(`/emails/drafts/${id}`, 'PUT', data)
  
  const deleteDraft = (id: number) =>
    api<any>(`/emails/drafts/${id}`, 'DELETE')

  // Signature APIs
  const getSignatures = async () => {
    const res = await api<{ items: Array<{ id: number; name: string; content_html: string; is_default: boolean }>; total: number }>('/signatures/')
    return res.items
  }
  const createSignature = (data: { name: string; content_html: string; is_default?: boolean }) =>
    api<{ id: number; name: string; content_html: string; is_default: boolean }>('/signatures/', 'POST', data)
  const updateSignature = (id: number, data: { name?: string; content_html?: string; is_default?: boolean }) =>
    api<{ id: number; name: string; content_html: string; is_default: boolean }>(`/signatures/${id}`, 'PUT', data)
  const deleteSignature = (id: number) => api<any>(`/signatures/${id}`, 'DELETE')
  const getDefaultSignature = () => api<{ signature: string | null }>('/signatures/default')

  // Attachment APIs
  const getAttachments = async (page = 1, limit = 50) => {
    return await api<{ items: { id: number; filename: string; content_type: string; size: number; email_id?: number; email_subject?: string }[]; total: number }>(`/attachments/list?page=${page}&limit=${limit}`)
  }
  const uploadAttachment = async (file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return await $fetch<{ id: number; filename: string; content_type: string; size: number }>(`${API_BASE}/attachments/upload`, {
      method: 'POST',
      headers: token.value ? { Authorization: `Bearer ${token.value}` } : {},
      body: formData
    })
  }
  const deleteAttachment = (id: number) => api<any>(`/attachments/${id}`, 'DELETE')
  const downloadAttachmentUrl = (id: number) => `${API_BASE}/attachments/${id}/download`
  
  // Email Export APIs (邮件导出)
  const exportEmailUrl = (id: number, format: 'eml' | 'pdf' = 'eml') => {
    // 获取用户时区
    const userTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
    return `${API_BASE}/emails/${id}/export?format=${format}&tz=${encodeURIComponent(userTimezone)}`
  }

  // Billing APIs (会员订阅)
  const getPlans = () => api<any[]>('/billing/plans')
  const createPlan = (data: any) => api<any>('/billing/plans', 'POST', data)
  const updatePlan = (id: number, data: any) => api<any>(`/billing/plans/${id}`, 'PUT', data)
  const deletePlan = (id: number) => api<any>(`/billing/plans/${id}`, 'DELETE')
  
  const getRedemptionCodes = (status?: string, planId?: number, page = 1, limit = 50) => {
    let url = `/billing/codes?page=${page}&limit=${limit}`
    if (status) url += `&status=${status}`
    if (planId) url += `&plan_id=${planId}`
    return api<any[]>(url)
  }
  const generateRedemptionCodes = (data: { plan_id: number; duration_days: number; count: number; prefix?: string }) =>
    api<{ codes: string[]; count: number }>('/billing/codes', 'POST', data)
  const getRedemptionCodeStats = () => api<{ total: number; unused: number; used: number; expired: number }>('/billing/codes/stats')
  const revokeRedemptionCode = (id: number) => api<any>(`/billing/codes/${id}`, 'DELETE')
  
  const getSubscriptionStatus = () => api<any>('/billing/subscription')
  const redeemCode = (code: string) => api<any>('/billing/redeem', 'POST', { code })
  const getRedemptionHistory = () => api<any[]>('/billing/history')

  // Login Sessions APIs (登录会话)
  interface LoginSession {
    id: number
    device_info: string | null
    browser: string | null
    os: string | null
    ip_address: string | null
    location: string | null
    is_active: boolean
    created_at: string | null
    last_active_at: string | null
    is_current: boolean
  }
  const getLoginSessions = (limit = 10) => api<LoginSession[]>(`/users/me/sessions?limit=${limit}`)
  const revokeSession = (sessionId: number) => api<any>(`/users/me/sessions/${sessionId}`, 'DELETE')
  const revokeAllSessions = () => api<any>('/users/me/sessions', 'DELETE')

  // Reserved Prefixes APIs (保留前缀)
  interface ReservedPrefix {
    id: number
    prefix: string
    category: string
    description: string | null
    is_active: boolean
    created_at: string | null
    updated_at: string | null
  }
  const getReservedPrefixes = (category?: string, isActive?: boolean, q?: string, page = 1, limit = 50) => {
    let url = `/prefixes/?page=${page}&limit=${limit}`
    if (category) url += `&category=${category}`
    if (isActive !== undefined) url += `&is_active=${isActive}`
    if (q) url += `&q=${encodeURIComponent(q)}`
    return api<{ items: ReservedPrefix[]; total: number }>(url)
  }
  const createReservedPrefix = (data: { prefix: string; category?: string; description?: string }) =>
    api<ReservedPrefix>('/prefixes/', 'POST', data)
  const updateReservedPrefix = (id: number, data: { prefix?: string; category?: string; description?: string; is_active?: boolean }) =>
    api<ReservedPrefix>(`/prefixes/${id}`, 'PUT', data)
  const deleteReservedPrefix = (id: number) => api<any>(`/prefixes/${id}`, 'DELETE')
  const getReservedPrefixCategories = () => api<string[]>('/prefixes/categories')
  const checkPrefixAvailability = (prefix: string) => api<{ available: boolean; reason: string | null; message: string }>(`/prefixes/check/${prefix}`)

  // Verification Code APIs (验证码)
  const sendVerificationCode = (email: string, purpose: string = 'register') =>
    api<{ status: string; message: string }>('/auth/send-verification-code', 'POST', { email, purpose })
  const verifyCode = (email: string, code: string, purpose: string = 'register') =>
    api<{ status: string; message: string }>('/auth/verify-code', 'POST', { email, code, purpose })
  const registerWithVerification = (data: { email: string; password: string; invite_code: string; verification_email: string; verification_code: string }) =>
    api<{ status: string; user_id: number; email: string }>('/auth/register-with-verification', 'POST', data)

  // Password Reset APIs (密码重置)
  const forgotPassword = (email: string) =>
    api<{ status: string; message: string }>('/auth/forgot-password', 'POST', { email })
  const resetPassword = (email: string, code: string, newPassword: string) =>
    api<{ status: string; message: string }>('/auth/reset-password', 'POST', { email, code, new_password: newPassword })

  // Recovery Email APIs (辅助邮箱)
  const sendRecoveryEmailCode = (email: string) =>
    api<{ status: string; message: string }>('/auth/send-recovery-email-code', 'POST', { email, purpose: 'update_recovery_email' })
  const updateRecoveryEmail = (newEmail: string, code: string) =>
    api<{ status: string; message: string; recovery_email: string }>('/auth/update-recovery-email', 'POST', { new_email: newEmail, code })

  // Email Templates APIs (邮件模板管理)
  interface EmailTemplate {
    id: number
    code: string
    name: string
    category: string
    description: string | null
    subject: string
    body_html: string
    body_text: string | null
    variables: string[] | null
    is_active: boolean
    created_at: string
    updated_at: string
  }
  const getEmailTemplates = (category?: string) => {
    let url = '/email-templates/'
    if (category) url += `?category=${category}`
    return api<EmailTemplate[]>(url)
  }
  const getEmailTemplate = (id: number) => api<EmailTemplate>(`/email-templates/${id}`)
  const createEmailTemplate = (data: { code: string; name: string; category: string; description?: string; subject: string; body_html: string; body_text?: string; variables?: string[]; is_active?: boolean }) =>
    api<EmailTemplate>('/email-templates/', 'POST', data)
  const updateEmailTemplate = (id: number, data: { name?: string; category?: string; description?: string; subject?: string; body_html?: string; body_text?: string; variables?: string[]; is_active?: boolean }) =>
    api<EmailTemplate>(`/email-templates/${id}`, 'PUT', data)
  const deleteEmailTemplate = (id: number) => api<any>(`/email-templates/${id}`, 'DELETE')
  const previewEmailTemplate = (id: number, variables: Record<string, string>) =>
    api<{ subject: string; body_html: string; body_text: string }>(`/email-templates/${id}/preview`, 'POST', variables)
  const sendTestEmail = (id: number, toEmail: string, variables: Record<string, string>) =>
    api<{ status: string; message: string }>(`/email-templates/${id}/test`, 'POST', { to_email: toEmail, variables })

  // Template Metadata APIs (模板元数据)
  interface TemplateVariable {
    key: string
    label: string
    type: string
    example: string
    required: boolean
  }
  interface TemplateMetadata {
    id: number
    code: string
    name: string
    category: string
    description: string | null
    trigger_description: string | null
    variables: TemplateVariable[]
    default_subject: string
    default_body_html: string
    default_body_text: string | null
    is_system: boolean
    sort_order: number
  }
  interface GlobalVariable {
    id: number
    key: string
    label: string
    value: string
    value_type: string
    description: string | null
  }
  const getTemplateMetadataList = (category?: string) => {
    let url = '/email-templates/metadata'
    if (category) url += `?category=${category}`
    return api<TemplateMetadata[]>(url)
  }
  const getTemplateMetadata = (code: string) => api<TemplateMetadata>(`/email-templates/metadata/${code}`)
  const getGlobalVariables = () => api<GlobalVariable[]>('/email-templates/global-variables')
  const updateGlobalVariable = (id: number, value: string) => api<GlobalVariable>(`/email-templates/global-variables/${id}`, 'PUT', { value })
  const resetTemplateToDefault = (id: number) => api<EmailTemplate>(`/email-templates/${id}/reset`, 'POST')
  
  // 模板手动发送
  const sendTemplateEmail = (id: number, data: { to: string; cc?: string; variables: Record<string, any> }) =>
    api<{ success: boolean; message: string; template_code: string; recipient: string }>(`/email-templates/${id}/send`, 'POST', data)
  
  // 模板触发规则管理
  interface SystemEvent {
    value: string
    label: string
    category: string
    category_label: string
    description: string
    variables: string[]
  }
  interface TemplateTriggerRule {
    id: number
    name: string
    trigger_type: string
    trigger_config: Record<string, any>
    conditions: Array<Record<string, any>> | null
    actions: Array<Record<string, any>>
    is_active: boolean
    execution_count: number
    created_at: string
  }
  const getAvailableEvents = () => api<SystemEvent[]>('/email-templates/events/available')
  const getTemplateTriggerRules = (templateCode: string) => api<TemplateTriggerRule[]>(`/email-templates/by-code/${templateCode}/rules`)
  const createTemplateTriggerRule = (templateCode: string, data: {
    trigger_type: string
    trigger_event?: string
    trigger_config?: Record<string, any>
    conditions?: Array<Record<string, any>>
    send_to_type: string
    send_to_email?: string
    cooldown_hours?: number
    is_enabled?: boolean
  }) => api<TemplateTriggerRule>(`/email-templates/by-code/${templateCode}/rules`, 'POST', data)
  const deleteTemplateTriggerRule = (ruleId: number) => api<{ success: boolean; message: string }>(`/email-templates/rules/${ruleId}`, 'DELETE')
  const toggleTemplateTriggerRule = (ruleId: number) => api<{ success: boolean; is_active: boolean; message: string }>(`/email-templates/rules/${ruleId}/toggle`, 'PUT')

  // 2FA APIs (两步验证)
  interface TwoFactorStatus {
    enabled: boolean
    has_secret: boolean
  }
  interface TwoFactorSetupResponse {
    secret: string
    qr_code: string
    provisioning_uri: string
  }
  const get2FAStatus = () => api<TwoFactorStatus>('/2fa/status')
  const setup2FA = () => api<TwoFactorSetupResponse>('/2fa/setup', 'POST')
  const enable2FA = (code: string) => api<{ status: string; message: string }>('/2fa/enable', 'POST', { code })
  const disable2FA = (code: string, password: string) => api<{ status: string; message: string }>('/2fa/disable', 'POST', { code, password })
  const verify2FA = (code: string) => api<{ status: string; message: string }>('/2fa/verify', 'POST', { code })

  // Blocklist APIs (黑名单)
  interface BlockedSender {
    id: number
    email: string
    reason: string | null
    created_at: string | null
  }
  const getBlockedSenders = async () => {
    const res = await api<{ items: BlockedSender[]; total: number }>('/blocklist/')
    return res.items
  }
  const addBlockedSender = (email: string, reason?: string) => api<BlockedSender>('/blocklist/', 'POST', { email, reason })
  const removeBlockedSender = (id: number) => api<any>(`/blocklist/${id}`, 'DELETE')

  // Aliases APIs (邮件别名)
  interface EmailAlias {
    id: number
    alias_email: string
    name: string | null
    is_active: boolean
  }
  const getAliases = async () => {
    const res = await api<{ items: EmailAlias[]; total: number }>('/aliases/')
    return res.items
  }
  const createAlias = (alias_prefix: string, name?: string) => api<EmailAlias>('/aliases/', 'POST', { alias_prefix, name })
  const updateAlias = (id: number, data: { name?: string; is_active?: boolean }) => api<EmailAlias>(`/aliases/${id}`, 'PUT', data)
  const deleteAlias = (id: number) => api<any>(`/aliases/${id}`, 'DELETE')

  // Tags APIs (邮件标签)
  interface Tag {
    id: number
    name: string
    color: string
    email_count: number
  }
  const getTags = async () => { const res = await api<{ items: Tag[]; total: number }>('/tags'); return res.items }
  const createTag = (name: string, color: string = '#3B82F6') => api<Tag>('/tags', 'POST', { name, color })
  const updateTag = (id: number, data: { name?: string; color?: string }) => api<Tag>(`/tags/${id}`, 'PUT', data)
  const deleteTag = (id: number) => api<any>(`/tags/${id}`, 'DELETE')
  const addTagToEmail = (emailId: number, tagId: number) => api<any>(`/tags/email/${emailId}/tag/${tagId}`, 'POST')
  const removeTagFromEmail = (emailId: number, tagId: number) => api<any>(`/tags/email/${emailId}/tag/${tagId}`, 'DELETE')
  const bulkAddTag = (emailIds: number[], tagId: number) => api<{ status: string; success_count: number; skipped_count: number }>('/tags/bulk/add', 'POST', { email_ids: emailIds, tag_id: tagId })
  const bulkRemoveTag = (emailIds: number[], tagId: number) => api<{ status: string; success_count: number; skipped_count: number }>('/tags/bulk/remove', 'POST', { email_ids: emailIds, tag_id: tagId })
  const getEmailsByTag = (tagId: number, page = 1, limit = 50) => api<{ items: any[]; total: number }>(`/tags/${tagId}/emails?page=${page}&limit=${limit}`)

  // Contacts APIs (通讯录)
  interface Contact {
    id: number
    name: string | null
    email: string | null
    phone: string | null
    notes: string | null
  }
  const getContacts = (q?: string, page: number = 1, limit: number = 50) => {
    const params = new URLSearchParams()
    if (q) params.set('q', q)
    params.set('page', String(page))
    params.set('limit', String(limit))
    return api<{ items: Contact[]; total: number; page: number; limit: number }>(`/contacts?${params}`)
  }
  const getContactSuggestions = (q: string) => api<{ name: string | null; email: string; source: string }[]>(`/contacts/suggestions?q=${encodeURIComponent(q)}`)
  const createContact = (data: { name: string; email: string; phone?: string; notes?: string }) => api<Contact>('/contacts', 'POST', data)
  const updateContact = (id: number, data: { name?: string; email?: string; phone?: string; notes?: string }) => api<Contact>(`/contacts/${id}`, 'PUT', data)
  const deleteContact = (id: number) => api<any>(`/contacts/${id}`, 'DELETE')
  const exportContactsUrl = (format: 'csv' | 'vcf') => `/api/contacts/export?format=${format}`
  const importContacts = async (file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return $fetch<{ status: string; imported: number; skipped: number; errors: string[] }>(`${API_BASE}/contacts/import`, {
      method: 'POST',
      headers: {
        ...(token.value ? { Authorization: `Bearer ${token.value}` } : {})
      },
      body: formData,
    })
  }

  // User Compose Templates APIs (用户写信模板)
  interface ComposeTemplate {
    id: number
    name: string | null
    subject: string | null
    body_html: string | null
    body_text: string | null
    created_at: string | null
  }
  interface ComposeTemplateListResponse {
    items: ComposeTemplate[]
    total: number
  }
  const getComposeTemplates = (q?: string) => api<ComposeTemplateListResponse>(`/templates${q ? `?q=${encodeURIComponent(q)}` : ''}`)
  const getComposeTemplate = (id: number) => api<ComposeTemplate>(`/templates/${id}`)
  const createComposeTemplate = (data: { name: string; subject?: string; body_html?: string; body_text?: string }) => api<ComposeTemplate>('/templates', 'POST', data)
  const updateComposeTemplate = (id: number, data: { name?: string; subject?: string; body_html?: string; body_text?: string }) => api<ComposeTemplate>(`/templates/${id}`, 'PUT', data)
  const deleteComposeTemplate = (id: number) => api<any>(`/templates/${id}`, 'DELETE')

  // External Accounts APIs (外部邮箱账号)
  interface ExternalAccount {
    id: number
    email: string
    provider: string
    imap_host: string
    imap_port: number
    smtp_host: string
    smtp_port: number
    is_active: boolean
    last_sync_at: string | null
  }
  interface ProviderPreset {
    name: string
    imap_host: string
    imap_port: number
    imap_ssl: boolean
    smtp_host: string
    smtp_port: number
    smtp_ssl: boolean
    smtp_starttls: boolean
  }
  // Email Import (邮件导入)
  interface ImportResult {
    total_found: number
    imported: number
    skipped_duplicate: number
    skipped_error: number
    errors: string[]
  }
  const importEmails = async (file: File, folderId?: number) => {
    const formData = new FormData()
    formData.append('file', file)
    const params = folderId ? `?folder_id=${folderId}` : ''
    return await $fetch<ImportResult>(`${API_BASE}/emails/import${params}`, {
      method: 'POST',
      headers: token.value ? { Authorization: `Bearer ${token.value}` } : {},
      body: formData,
    })
  }

  // ---- API Keys ----
  const getApiKeys = async (page = 1, limit = 20) =>
    api<{ items: any[]; total: number }>(`/api-keys/?page=${page}&limit=${limit}`)
  const createApiKey = (data: { description?: string; scopes: string[]; expires_in_days?: number; rate_limit_per_minute?: number }) =>
    api<{ api_key: string; key: any }>('/api-keys/', 'POST', data)
  const revokeApiKey = (id: number) => api<any>(`/api-keys/${id}`, 'DELETE')

  const listOperationAudits = (opts: {
    page?: number
    limit?: number
    action?: string
    status?: string
    user_id?: number
  } = {}) => {
    const params = new URLSearchParams()
    if (opts.page) params.set('page', String(opts.page))
    if (opts.limit) params.set('limit', String(opts.limit))
    if (opts.action) params.set('action', opts.action)
    if (opts.status) params.set('status', opts.status)
    if (opts.user_id != null) params.set('user_id', String(opts.user_id))
    const qs = params.toString()
    return api<{ items: any[]; total: number }>(`/admin/audit/operations${qs ? `?${qs}` : ''}`)
  }

  const listAdminBackups = () => api<{ directory: string; items: any[]; keep_count: number }>('/admin/backups')
  const triggerAdminBackup = () => api<{ status: string; message: string; duration_seconds: number; newest_file?: string }>('/admin/backups/trigger', 'POST')
  const getApiKeyAuditLogs = async (keyId?: number, page = 1, limit = 50) => {
    const params = new URLSearchParams({ page: String(page), limit: String(limit) })
    if (keyId) params.set('key_id', String(keyId))
    return api<any[]>(`/api-keys/audit/logs?${params}`)
  }

  const getExternalAccounts = async () => {
    const res = await api<{ items: ExternalAccount[]; total: number }>('/external-accounts/')
    return res.items
  }
  const createExternalAccount = (data: { email: string; password: string; provider?: string; imap_host?: string; imap_port?: number; imap_ssl?: boolean; smtp_host?: string; smtp_port?: number; smtp_ssl?: boolean; smtp_starttls?: boolean }) =>
    api<ExternalAccount>('/external-accounts/', 'POST', data)
  const updateExternalAccount = (id: number, data: { password?: string; is_active?: boolean }) =>
    api<ExternalAccount>(`/external-accounts/${id}`, 'PUT', data)
  const deleteExternalAccount = (id: number) => api<any>(`/external-accounts/${id}`, 'DELETE')
  const testExternalAccount = (id: number) => api<{ success: boolean; message: string }>(`/external-accounts/${id}/test`, 'POST')
  const syncExternalAccount = (id: number) => api<{ status: string; synced: number; last_sync_at: string | null; sync_error: string | null }>(`/external-accounts/${id}/sync`, 'POST')
  const getProviderPresets = () => api<Record<string, ProviderPreset>>('/external-accounts/providers')

  // Drive APIs (文件中转站)
  interface DriveFile {
    id: number
    filename: string
    original_filename: string
    content_type: string | null
    size: number
    share_code: string | null
    is_public: boolean
    download_count: number
    share_expires_at: string | null
    parent_id: number | null
    is_folder: boolean
    created_at: string
    updated_at: string | null
  }
  const getDriveFiles = async (page = 1, limit = 20, parentId?: number | null) => {
    const params = new URLSearchParams({ page: String(page), limit: String(limit) })
    if (parentId != null) params.set('parent_id', String(parentId))
    return await api<{ items: DriveFile[]; total: number; breadcrumbs: { id: number; name: string }[] }>(`/drive?${params}`)
  }
  const createDriveFolder = (name: string, parentId?: number | null) =>
    api<DriveFile>('/drive/folders', 'POST', { name, parent_id: parentId ?? null })
  const moveDriveItem = (itemId: number, targetParentId: number | null) =>
    api<DriveFile>(`/drive/${itemId}/move`, 'PATCH', { target_parent_id: targetParentId })
  const renameDriveItem = (itemId: number, name: string) =>
    api<DriveFile>(`/drive/${itemId}/rename`, 'PATCH', { name })
  const uploadDriveFile = async (file: File, parentId?: number | null) => {
    const formData = new FormData()
    formData.append('file', file)
    const params = parentId != null ? `?parent_id=${parentId}` : ''
    return await $fetch<DriveFile>(`${API_BASE}/drive/upload${params}`, {
      method: 'POST',
      headers: token.value ? { Authorization: `Bearer ${token.value}` } : {},
      body: formData
    })
  }
  const deleteDriveFile = (id: number) => api<any>(`/drive/${id}`, 'DELETE')
  const createDriveShare = (id: number, data: { is_public?: boolean; password?: string; expires_days?: number }) =>
    api<DriveFile>(`/drive/${id}/share`, 'POST', data)
  const removeDriveShare = (id: number) => api<any>(`/drive/${id}/share`, 'DELETE')
  const downloadDriveFileUrl = (id: number) => `${API_BASE}/drive/${id}/download`
  const previewDriveFileUrl = (id: number) => `${API_BASE}/drive/${id}/preview`
  const previewSharedFileUrl = (shareCode: string, password?: string) => `${API_BASE}/drive/share/${shareCode}/preview${password ? `?password=${encodeURIComponent(password)}` : ''}`
  const getShareInfo = (shareCode: string, password?: string) => api<{ original_filename: string; size: number; content_type: string; has_password: boolean; download_count: number }>(`/drive/share/${shareCode}${password ? `?password=${encodeURIComponent(password)}` : ''}`)
  const downloadSharedFileUrl = (shareCode: string, password?: string) => `${API_BASE}/drive/share/${shareCode}/download${password ? `?password=${encodeURIComponent(password)}` : ''}`

  // Calendar APIs (日历)
  interface CalendarEvent {
    id: number
    title: string
    description: string | null
    location: string | null
    start_time: string
    end_time: string
    all_day: boolean
    color: string
    reminder_minutes: number | null
    source_email_id: number | null
    created_at: string
    updated_at: string | null
  }
  interface CalendarEventInput {
    title: string
    description?: string | null
    location?: string | null
    start_time: string
    end_time: string
    all_day?: boolean
    color?: string
    reminder_minutes?: number | null
  }
  const getCalendarEvents = (start?: string, end?: string) => {
    const params = new URLSearchParams()
    if (start) params.set('start', start)
    if (end) params.set('end', end)
    const qs = params.toString()
    return api<CalendarEvent[]>(`/calendar${qs ? `?${qs}` : ''}`)
  }
  const createCalendarEvent = (data: CalendarEventInput) =>
    api<CalendarEvent>('/calendar', 'POST', data)
  const getCalendarEvent = (id: number) =>
    api<CalendarEvent>(`/calendar/${id}`)
  const updateCalendarEvent = (id: number, data: CalendarEventInput) =>
    api<CalendarEvent>(`/calendar/${id}`, 'PUT', data)
  const deleteCalendarEvent = (id: number) =>
    api<any>(`/calendar/${id}`, 'DELETE')
  const importIcs = async (file: File) => {
    const formData = new FormData()
    formData.append('file', file)
    return await $fetch<{ total_found: number; imported: number; skipped: number; errors: string[] }>(`${API_BASE}/calendar/import-ics`, {
      method: 'POST',
      headers: token.value ? { Authorization: `Bearer ${token.value}` } : {},
      body: formData,
    })
  }
  const exportCalendarIcs = async (start?: string, end?: string) => {
    const params = new URLSearchParams()
    if (start) params.set('start', start)
    if (end) params.set('end', end)
    const qs = params.toString()
    const blob = await $fetch<Blob>(`${API_BASE}/calendar/export.ics${qs ? `?${qs}` : ''}`, {
      headers: token.value ? { Authorization: `Bearer ${token.value}` } : {},
      responseType: 'blob',
    })
    const url = URL.createObjectURL(blob as any)
    const a = document.createElement('a')
    a.href = url
    a.download = `talentmail-calendar-${new Date().toISOString().slice(0, 10)}.ics`
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  // Encryption APIs (PGP 加密)
  interface PgpKeyInfo {
    has_key: boolean
    fingerprint: string | null
    created_at: string | null
    public_key: string | null
  }
  interface PgpLookupResult {
    email: string
    has_key: boolean
    fingerprint: string | null
    public_key: string | null
  }
  const getMyPgpKey = () => api<PgpKeyInfo>('/encryption/my-key')
  const uploadMyPgpKey = (publicKey: string, fingerprint?: string) =>
    api<PgpKeyInfo>('/encryption/my-key', 'POST', { public_key: publicKey, fingerprint })
  const deleteMyPgpKey = () => api<any>('/encryption/my-key', 'DELETE')
  const lookupPgpKey = (email: string) =>
    api<PgpLookupResult>(`/encryption/lookup?email=${encodeURIComponent(email)}`)

  // Workflow APIs (工作流)
  interface SystemWorkflow {
    id: number
    code: string
    name: string
    name_en: string | null
    description: string | null
    category: string
    nodes: any[]
    edges: any[]
    config_schema: any
    default_config: any
    version: number
    is_active: boolean
  }
  interface WorkflowExecution {
    id: number
    workflow_type: string
    workflow_id: number
    workflow_version: number | null
    user_id: number | null
    trigger_type: string | null
    status: string
    started_at: string | null
    finished_at: string | null
    result: any
    error_message: string | null
  }
  const getSystemWorkflows = (category?: string) => {
    let url = '/workflows/system'
    if (category) url += `?category=${category}`
    return api<SystemWorkflow[]>(url)
  }
  const getSystemWorkflow = (code: string) => api<SystemWorkflow>(`/workflows/system/${code}`)
  const getSystemWorkflowConfig = (code: string) => api<{ workflow_id: number; workflow_code: string; config_schema: any; default_config: any; custom_config: any; effective_config: any }>(`/workflows/system/${code}/config`)
  const updateSystemWorkflow = (code: string, data: { is_active?: boolean; name?: string; description?: string }) => api<SystemWorkflow>(`/workflows/system/${code}`, 'PATCH', data)
  const updateSystemWorkflowConfig = (code: string, config: any, nodeConfigs?: any) => api<any>(`/workflows/system/${code}/config`, 'PUT', { config, node_configs: nodeConfigs })
  const executeSystemWorkflow = (code: string, triggerData: any) => api<{ success: boolean; result: any }>(`/workflows/system/${code}/execute`, 'POST', { trigger_data: triggerData })
  const getWorkflowExecutions = (workflowType?: string, workflowId?: number, status?: string, limit = 50) => {
    let url = `/workflows/executions?limit=${limit}`
    if (workflowType) url += `&workflow_type=${workflowType}`
    if (workflowId) url += `&workflow_id=${workflowId}`
    if (status) url += `&status=${status}`
    return api<WorkflowExecution[]>(url)
  }
  const getWorkflowExecutionDetail = (executionId: number) => api<{ execution: WorkflowExecution; node_executions: any[] }>(`/workflows/executions/${executionId}`)
  const getNodeTypes = (category?: string) => {
    let url = '/workflows/node-types'
    if (category) url += `?category=${category}`
    return api<any[]>(url)
  }

  // Custom Workflow APIs (自定义工作流)
  interface CustomWorkflow {
    id: number
    name: string
    description: string | null
    owner_id: number | null
    scope: string
    category: string | null
    status: string
    is_active: boolean
    version: number
    execution_count: number
    config?: any
    config_schema?: any
    default_config?: any
  }
  interface WorkflowDetail {
    workflow: CustomWorkflow
    nodes: Array<{
      node_id: string
      node_type: string
      node_subtype: string
      name: string | null
      position_x: number
      position_y: number
      config: any
    }>
    edges: Array<{
      edge_id: string
      source_node_id: string
      target_node_id: string
      source_handle: string | null
      target_handle: string | null
      label: string | null
    }>
  }
  const getWorkflows = async (scope?: string, status?: string) => {
    let url = '/workflows/'
    const params: string[] = []
    if (scope) params.push(`scope=${scope}`)
    if (status) params.push(`status=${status}`)
    if (params.length > 0) url += '?' + params.join('&')
    const res = await api<{ items: CustomWorkflow[]; total: number }>(url)
    return res.items
  }
  const createWorkflow = (data: { name: string; description?: string; category?: string }) =>
    api<CustomWorkflow>('/workflows/', 'POST', data)
  const getWorkflow = (id: number) => api<WorkflowDetail>(`/workflows/${id}`)
  const updateWorkflow = (id: number, data: { name?: string; description?: string; category?: string; is_active?: boolean; config?: any; config_schema?: any; default_config?: any }) =>
    api<CustomWorkflow>(`/workflows/${id}`, 'PUT', data)
  const saveWorkflowCanvas = (id: number, nodes: any[], edges: any[]) =>
    api<{ success: boolean; version: number; nodes_count: number; edges_count: number }>(`/workflows/${id}/canvas`, 'PUT', { nodes, edges })
  const publishWorkflow = (id: number) => api<CustomWorkflow>(`/workflows/${id}/publish`, 'POST')
  const deleteWorkflow = (id: number) => api<{ success: boolean }>(`/workflows/${id}`, 'DELETE')
  
  // Workflow Execution APIs (工作流执行)
  interface WorkflowExecutionResult {
    success: boolean
    execution_id: number
    status: string
    result: any
    error_message: string | null
    nodes_executed: number
    duration_ms: number
  }
  const executeWorkflow = (id: number, triggerData?: any, config?: any) =>
    api<WorkflowExecutionResult>(`/workflows/${id}/execute`, 'POST', { trigger_data: triggerData, config })
  const testWorkflow = (id: number, triggerData?: any) =>
    api<WorkflowExecutionResult>(`/workflows/${id}/test`, 'POST', { trigger_data: triggerData })
  
  // Workflow Version History APIs (工作流版本历史)
  interface WorkflowVersion {
    version: number
    nodes_snapshot: any[]
    edges_snapshot: any[]
    change_summary: string | null
    created_at: string
    nodes_count: number
    edges_count: number
  }
  const getWorkflowVersions = (workflowId: number) =>
    api<WorkflowVersion[]>(`/workflows/${workflowId}/versions`)
  const getWorkflowVersion = (workflowId: number, version: number) =>
    api<WorkflowVersion>(`/workflows/${workflowId}/versions/${version}`)
  const restoreWorkflowVersion = (workflowId: number, version: number) =>
    api<{ success: boolean; new_version: number; message: string }>(`/workflows/${workflowId}/versions/${version}/restore`, 'POST')

  // Workflow Template APIs (工作流模板)
  interface WorkflowTemplateListItem {
    id: number
    name: string
    name_en: string | null
    description: string | null
    category: string
    source_type: string
    author_name: string | null
    preview_image: string | null
    thumbnail: string | null
    use_count: number
    favorite_count: number
    is_featured: boolean
    tags: string[]
    is_favorited: boolean
    node_count: number
  }
  interface WorkflowTemplate extends WorkflowTemplateListItem {
    description_en: string | null
    author_id: number | null
    nodes: any[]
    edges: any[]
    default_config: any
    review_status: string
    version: string
    is_active: boolean
    created_at: string
    updated_at: string
  }
  const getWorkflowTemplates = (options?: { category?: string; source_type?: string; tag?: string; q?: string; featured_only?: boolean; favorites_only?: boolean; page?: number; limit?: number }) => {
    let url = '/workflow-templates/'
    const params: string[] = []
    if (options?.category) params.push(`category=${options.category}`)
    if (options?.source_type) params.push(`source_type=${options.source_type}`)
    if (options?.tag) params.push(`tag=${encodeURIComponent(options.tag)}`)
    if (options?.q) params.push(`q=${encodeURIComponent(options.q)}`)
    if (options?.featured_only) params.push('featured_only=true')
    if (options?.favorites_only) params.push('favorites_only=true')
    if (options?.page) params.push(`page=${options.page}`)
    if (options?.limit) params.push(`limit=${options.limit}`)
    if (params.length > 0) url += '?' + params.join('&')
    return api<WorkflowTemplateListItem[]>(url)
  }
  const getWorkflowTemplateCategories = () => api<Array<{ value: string; label: string; count: number }>>('/workflow-templates/categories')
  const getWorkflowTemplateTags = () => api<Array<{ tag: string; count: number }>>('/workflow-templates/tags')
  const getWorkflowTemplate = (id: number) => api<WorkflowTemplate>(`/workflow-templates/${id}`)
  const useWorkflowTemplate = (id: number, data?: { name?: string; description?: string; scope?: string }) =>
    api<{ success: boolean; workflow_id: number; scope: string; message: string }>(`/workflow-templates/${id}/use`, 'POST', data || {})
  const toggleWorkflowTemplateFavorite = (id: number) =>
    api<{ success: boolean; is_favorited: boolean; favorite_count: number; message: string }>(`/workflow-templates/${id}/favorite`, 'POST')
  // Admin APIs
  const createWorkflowTemplate = (data: { name: string; name_en?: string; description?: string; description_en?: string; category?: string; nodes: any[]; edges: any[]; default_config?: any; tags?: string[] }) =>
    api<WorkflowTemplate>('/workflow-templates/', 'POST', data)
  const updateWorkflowTemplate = (id: number, data: { name?: string; name_en?: string; description?: string; description_en?: string; category?: string; nodes?: any[]; edges?: any[]; default_config?: any; is_active?: boolean; is_featured?: boolean; tags?: string[] }) =>
    api<WorkflowTemplate>(`/workflow-templates/${id}`, 'PUT', data)
  const deleteWorkflowTemplate = (id: number) => api<{ success: boolean; message: string }>(`/workflow-templates/${id}`, 'DELETE')
  const getPendingWorkflowTemplates = (page = 1, limit = 20) =>
    api<WorkflowTemplateListItem[]>(`/workflow-templates/admin/pending?page=${page}&limit=${limit}`)
  const reviewWorkflowTemplate = (id: number, action: 'approve' | 'reject') =>
    api<{ success: boolean; message: string }>(`/workflow-templates/${id}/review?action=${action}`, 'POST')

  // Changelog APIs (更新日志)
  interface Changelog {
    id: number
    version: string
    title: string
    content: string
    type: string
    category: string | null
    is_major: boolean
    is_published: boolean
    published_at: string | null
    author: string | null
    tags: string[] | null
    breaking_changes: string | null
    migration_notes: string | null
    created_at: string
    updated_at: string
  }
  interface ChangelogListResponse {
    items: Changelog[]
    total: number
    page: number
    page_size: number
    has_more: boolean
  }
  const getChangelogs = (options?: { page?: number; page_size?: number; type?: string; category?: string; is_major?: boolean; sort_order?: 'desc' | 'asc' }) => {
    let url = '/changelogs'
    const params: string[] = []
    if (options?.page) params.push(`page=${options.page}`)
    if (options?.page_size) params.push(`page_size=${options.page_size}`)
    if (options?.type) params.push(`type=${options.type}`)
    if (options?.category) params.push(`category=${options.category}`)
    if (options?.is_major !== undefined) params.push(`is_major=${options.is_major}`)
    if (options?.sort_order) params.push(`sort_order=${options.sort_order}`)
    if (params.length > 0) url += '?' + params.join('&')
    return api<ChangelogListResponse>(url)
  }
  const getLatestChangelog = () => api<Changelog>('/changelogs/latest')
  const getChangelog = (id: number) => api<Changelog>(`/changelogs/${id}`)
  const createChangelog = (data: { version: string; title: string; content: string; type?: string; category?: string; is_major?: boolean; is_published?: boolean; author?: string; tags?: string[]; breaking_changes?: string; migration_notes?: string }) =>
    api<Changelog>('/changelogs', 'POST', data)
  const updateChangelog = (id: number, data: { version?: string; title?: string; content?: string; type?: string; category?: string; is_major?: boolean; is_published?: boolean; author?: string; tags?: string[]; breaking_changes?: string; migration_notes?: string }) =>
    api<Changelog>(`/changelogs/${id}`, 'PUT', data)
  const deleteChangelog = (id: number) => api<{ message: string }>(`/changelogs/${id}`, 'DELETE')
  const publishChangelog = (id: number) => api<Changelog>(`/changelogs/${id}/publish`, 'POST')
  const unpublishChangelog = (id: number) => api<Changelog>(`/changelogs/${id}/unpublish`, 'POST')

  return { api, login, login2FA, logout, getSSOStatus, getSSOLoginUrl, getRegistrationPolicy, ssoCallback, ssoBind, getMySsoStatus, getFolders, createFolder, updateFolder, deleteFolder, getEmails, getEmail, getEmailThread, sendEmail, syncEmails, markEmailRead, deleteEmail, markEmailStarred, snoozeEmail, getAllEmails, getSnoozedEmails, searchEmails, getTrackingStats, resendEmail, bulkMarkRead, bulkMarkStarred, bulkMoveEmails, bulkDeleteEmails, bulkArchiveEmails, getWhitelist, addToWhitelist, removeFromWhitelist, markAsSpam, markAsNotSpam, getMe, updateMe, changePassword, listAppPasswords, createAppPassword, revokeAppPassword, getStorageStats, getInviteCodes, createInviteCode, deleteInviteCode, getInviteCodeUsages, getUsers, updateUserPermissions, adminCreateUser, adminDeleteUser, getPoolMailboxes, createPoolMailbox, deletePoolMailbox, extendPoolMailbox, restorePoolMailbox, getPoolMailboxEmails, getPoolStats, getPoolActivityLogs, markPoolEmailRead, getPoolAdminSettings, updatePoolAdminSettings, runPoolAdminCleanup, saveDraft, updateDraft, deleteDraft, getSignatures, createSignature, updateSignature, deleteSignature, getDefaultSignature, getAttachments, uploadAttachment, deleteAttachment, downloadAttachmentUrl, exportEmailUrl, getPlans, createPlan, updatePlan, deletePlan, getRedemptionCodes, generateRedemptionCodes, getRedemptionCodeStats, revokeRedemptionCode, getSubscriptionStatus, redeemCode, getRedemptionHistory, getLoginSessions, revokeSession, revokeAllSessions, getReservedPrefixes, createReservedPrefix, updateReservedPrefix, deleteReservedPrefix, getReservedPrefixCategories, checkPrefixAvailability, sendVerificationCode, verifyCode, registerWithVerification, forgotPassword, resetPassword, sendRecoveryEmailCode, updateRecoveryEmail, getEmailTemplates, getEmailTemplate, createEmailTemplate, updateEmailTemplate, deleteEmailTemplate, previewEmailTemplate, sendTestEmail, getTemplateMetadataList, getTemplateMetadata, getGlobalVariables, updateGlobalVariable, resetTemplateToDefault, sendTemplateEmail, getAvailableEvents, getTemplateTriggerRules, createTemplateTriggerRule, deleteTemplateTriggerRule, toggleTemplateTriggerRule, get2FAStatus, setup2FA, enable2FA, disable2FA, verify2FA, getBlockedSenders, addBlockedSender, removeBlockedSender, getAliases, createAlias, updateAlias, deleteAlias, getTags, createTag, updateTag, deleteTag, addTagToEmail, removeTagFromEmail, bulkAddTag, bulkRemoveTag, getEmailsByTag, getContacts, getContactSuggestions, createContact, updateContact, deleteContact, exportContactsUrl, importContacts, getComposeTemplates, getComposeTemplate, createComposeTemplate, updateComposeTemplate, deleteComposeTemplate, importEmails, getCalendarEvents, createCalendarEvent, getCalendarEvent, updateCalendarEvent, deleteCalendarEvent, importIcs, exportCalendarIcs, getMyPgpKey, uploadMyPgpKey, deleteMyPgpKey, lookupPgpKey, getApiKeys, createApiKey, revokeApiKey, getApiKeyAuditLogs, listOperationAudits, listAdminBackups, triggerAdminBackup, getExternalAccounts, createExternalAccount, updateExternalAccount, deleteExternalAccount, testExternalAccount, syncExternalAccount, getProviderPresets, getDriveFiles, uploadDriveFile, deleteDriveFile, createDriveFolder, moveDriveItem, renameDriveItem, createDriveShare, removeDriveShare, downloadDriveFileUrl, previewDriveFileUrl, getShareInfo, downloadSharedFileUrl, previewSharedFileUrl, getSystemWorkflows, getSystemWorkflow, getSystemWorkflowConfig, updateSystemWorkflow, updateSystemWorkflowConfig, executeSystemWorkflow, getWorkflowExecutions, getWorkflowExecutionDetail, getNodeTypes, getWorkflows, createWorkflow, getWorkflow, updateWorkflow, saveWorkflowCanvas, publishWorkflow, deleteWorkflow, executeWorkflow, testWorkflow, getWorkflowVersions, getWorkflowVersion, restoreWorkflowVersion, getWorkflowTemplates, getWorkflowTemplateCategories, getWorkflowTemplateTags, getWorkflowTemplate, useWorkflowTemplate, toggleWorkflowTemplateFavorite, createWorkflowTemplate, updateWorkflowTemplate, deleteWorkflowTemplate, getPendingWorkflowTemplates, reviewWorkflowTemplate, getChangelogs, getLatestChangelog, getChangelog, createChangelog, updateChangelog, deleteChangelog, publishChangelog, unpublishChangelog, token }
}

import { connectorRoutes } from "../../modules/connectors/routes.js";
﻿// api/src/app/routes/index.ts

import type { FastifyInstance } from 'fastify'

import { adminRoutes } from "../../modules/admin/routes.js";
import { socialLinkRoutes } from "../../modules/auth/socialLinks.js";
import { paymentNoticeRoutes } from "../../modules/paymentNotices/routes.js";
import { appearanceRoutes } from "../../modules/appearance/routes.js";
import { authRoutes } from '../../modules/auth/routes.js'
import { userRoutes } from '../../modules/user/routes.js'
import { servicesRoutes } from '../../modules/services/routes.js'
import { paymentsRoutes } from '../../modules/payments/routes.js'
import { activityRoutes } from '../../modules/activity/routes.js'
import { referralsRoutes } from '../../modules/referrals/routes.js'
import { pushRoutes } from '../../modules/notifications/push.js'
import { promoRoutes } from '../../modules/promo/routes.js'
import { promoAdminRoutes } from '../../modules/promo/adminRoutes.js'
import { reviewsRoutes } from '../../modules/reviews/routes.js'
import { serverStatusRoutes } from '../../modules/serverStatus/routes.js'
import { emailValidationRoutes } from '../../modules/emailValidation/routes.js'
import { supportRoutes } from '../../modules/support/routes.js'
import { supportInternalRoutes } from '../../modules/support/internalRoutes.js'
import { supportAdminRoutes } from '../../modules/support/adminRoutes.js'
import { helpRoutes } from '../../modules/help/helpRoutes.js'
import { gatewayRoutes } from '../../modules/gateway/routes.js'
import { gatewayTrafficRoutes } from '../../modules/gateway/trafficRoutes.js'
import { newsRoutes } from '../../modules/news/routes.js'

export async function registerRoutes(app: FastifyInstance) {
  await app.register(
    async (api) => {
      await authRoutes(api)
      await userRoutes(api)
      await socialLinkRoutes(api)
      await servicesRoutes(api)
      await paymentsRoutes(api)
      await activityRoutes(api)
      await referralsRoutes(api)
      await adminRoutes(api)
      await appearanceRoutes(api)
      await paymentNoticeRoutes(api)
      await connectorRoutes(api)
      await promoRoutes(api)
      await promoAdminRoutes(api)
      await reviewsRoutes(api)
      await serverStatusRoutes(api)
      await emailValidationRoutes(api)
      await supportRoutes(api)
      await supportInternalRoutes(api)
      await supportAdminRoutes(api)
      await helpRoutes(api)
      await gatewayRoutes(api)
      await gatewayTrafficRoutes(api)

      // 🔔 Billing HTTP Push + Notifications
      await pushRoutes(api)
      // News editor: drafts, scheduling, publication
      await newsRoutes(api)
    },
    { prefix: '/api' }
  )
}

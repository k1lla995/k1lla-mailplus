import orm from '../entity/orm';
import email from '../entity/email';
import { attConst, emailConst, isDel, recycleReasonConst, settingConst } from '../const/entity-const';
import { and, desc, eq, gt, inArray, lt, count, asc, sql, ne, or, like, lte, gte, getTableColumns } from 'drizzle-orm';
import { star } from '../entity/star';
import settingService from './setting-service';
import accountService from './account-service';
import BizError from '../error/biz-error';
import emailUtils from '../utils/email-utils';
import verifyUtils from '../utils/verify-utils';
import blockedSenders from './blocked-sender-service';
import fileUtils from '../utils/file-utils';
import { Resend } from 'resend';
import attService from './att-service';
import { parseHTML } from 'linkedom';
import userService from './user-service';
import roleService from './role-service';
import user from '../entity/user';
import dayjs from 'dayjs';
import kvConst from '../const/kv-const';
import { t } from '../i18n/i18n'
import domainUtils from '../utils/domain-uitls';
import account from "../entity/account";
import { att } from '../entity/att';
import adminUtils from '../utils/admin-utils';
import constant from '../const/constant';

const DELETE_BATCH_SIZE = 500;
const AUTO_CLEAN_BATCHES = 5;
// Unsubscribe headers may contain recipient-specific tokens. Keep them in the owner's mailbox.
const { listUnsubscribe: _privateHeader, ...adminMailColumns } = getTableColumns(email);

function trashCutoff() {
	return dayjs().subtract(30, 'day').format('YYYY-MM-DD HH:mm:ss');
}

function recoverableMail(cutoff = trashCutoff()) {
	return and(eq(email.isDel, isDel.DELETE), or(sql`${email.deleteTime} IS NULL`, gt(email.deleteTime, cutoff)));
}

function matchEmailIds(value) {
	const ids = String(value ?? '').split(',').map(Number).filter(id => Number.isSafeInteger(id) && id > 0);
	return sql`${email.emailId} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;
}

const emailService = {

	async list(c, params, userId) {

		let { emailId, type, accountId, size, timeSort, allReceive } = params;

		size = Number(size);
		emailId = Number(emailId);
		timeSort = Number(timeSort);
		accountId = Number(accountId);
		allReceive = Number(allReceive);

		if (size > 50) {
			size = 50;
		}

		if (!emailId) {

			if (timeSort) {
				emailId = 0;
			} else {
				emailId = 9999999999;
			}

		}

		if (isNaN(allReceive)) {
			let accountRow = await accountService.selectById(c, accountId);
			allReceive = accountRow.allReceive;
		}

		const query = orm(c)
			.select({
				...email,
				starId: star.starId
			})
			.from(email)
			.leftJoin(
				star,
				and(
					eq(star.emailId, email.emailId),
					eq(star.userId, userId)
				)
			).leftJoin(
				account,
				eq(account.accountId, email.accountId)
			)
			.where(
				and(
					allReceive ? eq(1,1) : eq(email.accountId, accountId),
					eq(email.userId, userId),
					timeSort ? gt(email.emailId, emailId) : lt(email.emailId, emailId),
					eq(email.type, type),
					eq(email.isDel, isDel.NORMAL),
					eq(account.isDel, isDel.NORMAL)
				)
			);

		if (timeSort) {
			query.orderBy(asc(email.emailId));
		} else {
			query.orderBy(desc(email.emailId));
		}

		const listQuery = query.limit(size).all();

		const totalQuery = orm(c).select({ total: count() }).from(email)
			.leftJoin(
				account,
				eq(account.accountId, email.accountId)
			)
			.where(
				and(
					allReceive ? eq(1,1) : eq(email.accountId, accountId),
					eq(email.userId, userId),
					eq(email.type, type),
					eq(email.isDel, isDel.NORMAL),
					eq(account.isDel, isDel.NORMAL)
				)
		).get();

		const latestEmailQuery = orm(c).select().from(email).where(
			and(
				allReceive ? eq(1,1) : eq(email.accountId, accountId),
				eq(email.userId, userId),
				eq(email.type, type),
				eq(email.isDel, isDel.NORMAL)
			))
			.orderBy(desc(email.emailId)).limit(1).get();

		let [list, totalRow, latestEmail] = await Promise.all([listQuery, totalQuery, latestEmailQuery]);

		list = list.map(item => ({
			...item,
			isStar: item.starId != null ? 1 : 0
		}));


		await this.emailAddAtt(c, list);

		if (!latestEmail) {
			latestEmail = {
				emailId: 0,
				accountId: accountId,
				userId: userId,
			}
		}

		return { list, total: totalRow.total, latestEmail };
	},

	async delete(c, params, userId) {
		const { emailIds } = params;
		await orm(c).update(email).set({
			isDel: isDel.DELETE,
			deleteTime: dayjs().format('YYYY-MM-DD HH:mm:ss'),
			recycleReason: recycleReasonConst.RECENT_DELETE
		}).where(
			and(
				eq(email.userId, userId),
				eq(email.isDel, isDel.NORMAL),
				matchEmailIds(emailIds)))
			.run();
	},

	async recycleList(c, params, userId) {
		let { emailId, size, timeSort, query: searchQuery, recycleReason } = params;
		size = Math.min(Math.max(Number(size) || 50, 1), 50);
		emailId = Number(emailId) || (Number(timeSort) ? 0 : 9999999999);
		timeSort = Number(timeSort);

		const expiresAt = trashCutoff();
		const autoCleaned = await this.clearExpired(c, userId, expiresAt);
		const baseFilters = [
			eq(email.userId, userId),
			recoverableMail(expiresAt),
			ne(email.status, emailConst.status.SAVING)
		];
		if (Object.values(recycleReasonConst).includes(recycleReason)) {
			baseFilters.push(eq(email.recycleReason, recycleReason));
		}
		if (searchQuery?.trim()) {
			const value = '%' + searchQuery.trim() + '%';
			baseFilters.push(or(
				sql`${email.sendEmail} COLLATE NOCASE LIKE ${value}`,
				sql`${email.name} COLLATE NOCASE LIKE ${value}`,
				sql`${email.toEmail} COLLATE NOCASE LIKE ${value}`,
				sql`${email.subject} COLLATE NOCASE LIKE ${value}`,
				sql`${email.text} COLLATE NOCASE LIKE ${value}`,
				sql`${email.content} COLLATE NOCASE LIKE ${value}`
			));
		}
		const filters = [...baseFilters, timeSort ? gt(email.emailId, emailId) : lt(email.emailId, emailId)];
		const query = orm(c).select({ ...email, starId: star.starId }).from(email)
			.leftJoin(star, and(eq(star.emailId, email.emailId), eq(star.userId, userId)))
			.where(and(...filters));
		if (timeSort) query.orderBy(asc(email.emailId)); else query.orderBy(desc(email.emailId));

		const warningAt = dayjs().subtract(23, 'day').format('YYYY-MM-DD HH:mm:ss');
		const [list, totalRow, expiringRow] = await Promise.all([
			query.limit(size).all(),
			orm(c).select({ total: count() }).from(email).where(and(...baseFilters)).get(),
			orm(c).select({ total: count() }).from(email).where(and(
				eq(email.userId, userId), eq(email.isDel, isDel.DELETE),
				gt(email.deleteTime, expiresAt), lte(email.deleteTime, warningAt)
			)).get()
		]);
		list.forEach(item => item.isStar = item.starId != null ? 1 : 0);
		await this.emailAddAtt(c, list);
		return { list, total: totalRow.total, latestEmail: { emailId: 0, userId }, expiringCount: expiringRow.total, autoCleaned };
	},

	async restore(c, params, userId) {
		const result = await orm(c).update(email).set({ isDel: isDel.NORMAL, deleteTime: null, recycleReason: null }).where(and(
			eq(email.userId, userId), recoverableMail(), matchEmailIds(params.emailIds)
		)).run();
		return result.meta?.changes || 0;
	},

	async permanentDelete(c, params, userId) {
		return this.removeEmailData(c, and(
			eq(email.userId, userId), eq(email.isDel, isDel.DELETE), matchEmailIds(params.emailIds)
		));
	},

	async clearRecycle(c, userId) {
		return this.removeEmailData(c, and(eq(email.userId, userId), eq(email.isDel, isDel.DELETE)));
	},

	async clearExpired(c, userId, expiresAt = trashCutoff()) {
		// 给同一 Worker 请求内的列表和定时统计留出查询预算，下次从最早过期的邮件继续。
		return this.removeEmailData(c, and(
			eq(email.isDel, isDel.DELETE), lte(email.deleteTime, expiresAt),
			userId == null ? undefined : eq(email.userId, userId)
		), { maxBatches: AUTO_CLEAN_BATCHES, orderBy: [asc(email.deleteTime), asc(email.emailId)] });
	},

	async removeEmailData(c, condition, { maxBatches = Infinity, orderBy = [asc(email.emailId)] } = {}) {
		const db = orm(c);
		// 同一事务内按相同顺序取一批，最后删除邮件。无需把每个 ID 绑定成查询参数。
		const targets = db.select({ id: email.emailId }).from(email)
			.where(condition).orderBy(...orderBy).limit(DELETE_BATCH_SIZE);
		let total = 0;
		for (let i = 0; i < maxBatches; i++) {
			const [attachments, , deleted] = await db.batch([
				db.delete(att).where(inArray(att.emailId, targets)).returning({ key: att.key }),
				db.delete(star).where(inArray(star.emailId, targets)),
				db.delete(email).where(inArray(email.emailId, targets))
			]);
			await attService.deleteUnusedObjects(c, attachments);
			total += deleted.meta.changes;
			if (deleted.meta.changes < DELETE_BATCH_SIZE) break;
		}
		return total;
	},

	async search(c, params, userId) {
		let { query, recipient, sender, attachmentFormat, words, after, before, minSize, maxSize, hasAttachment, includeRecycle, limit } = params;
		limit = Math.min(Math.max(Number(limit) || 50, 1), 50);

		const conditions = [
			eq(email.userId, userId),
			includeRecycle === 'true' || includeRecycle === true ? or(eq(email.isDel, isDel.NORMAL), recoverableMail()) : eq(email.isDel, isDel.NORMAL),
			ne(email.status, emailConst.status.SAVING)
		];
		const contains = (column, value) => sql`${column} COLLATE NOCASE LIKE ${'%' + value.trim() + '%'}`;

		if (query?.trim()) {
			conditions.push(or(
				contains(email.sendEmail, query), contains(email.name, query), contains(email.toEmail, query),
				contains(email.subject, query), contains(email.text, query), contains(email.content, query)
			));
		}
		if (recipient?.trim()) conditions.push(contains(email.toEmail, recipient));
		if (sender?.trim()) conditions.push(or(contains(email.sendEmail, sender), contains(email.name, sender)));
		const attachmentFormats = String(attachmentFormat || '')
			.toLowerCase()
			.split(/[\s,;]+/)
			.map(format => format.trim().replace(/^\.+/, ''))
			.filter(format => /^[a-z0-9][a-z0-9.+-]{0,31}$/i.test(format))
			.slice(0, 12);
		if (attachmentFormats.length) {
			conditions.push(sql`EXISTS (
				SELECT 1 FROM attachments a
				WHERE a.email_id = ${email.emailId}
					AND a.type = ${attConst.type.ATT}
					AND (${or(...attachmentFormats.map(format => sql`(
						a.filename COLLATE NOCASE LIKE ${'%.' + format}
						OR a.key COLLATE NOCASE LIKE ${'%.' + format}
					)`))})
			)`);
		}
		if (words?.trim()) conditions.push(or(contains(email.subject, words), contains(email.text, words), contains(email.content, words)));
		if (after) conditions.push(gte(email.createTime, `${after} 00:00:00`));
		if (before) conditions.push(lte(email.createTime, `${before} 23:59:59`));

		const minBytes = minSize === '' || minSize == null ? null : Number(minSize) * 1024 * 1024;
		const maxBytes = maxSize === '' || maxSize == null ? null : Number(maxSize) * 1024 * 1024;
		const estimatedMessageSize = sql`(
			COALESCE(LENGTH(${email.text}), 0) + COALESCE(LENGTH(${email.content}), 0) +
			COALESCE((SELECT SUM(a.size) FROM attachments a WHERE a.email_id = ${email.emailId}), 0)
		)`;
		if (hasAttachment === 'true') conditions.push(sql`EXISTS (SELECT 1 FROM attachments a WHERE a.email_id = ${email.emailId})`);
		if (hasAttachment === 'false') conditions.push(sql`NOT EXISTS (SELECT 1 FROM attachments a WHERE a.email_id = ${email.emailId})`);
		if (minBytes != null && Number.isFinite(minBytes) && minBytes >= 0) conditions.push(sql`${estimatedMessageSize} >= ${minBytes}`);
		if (maxBytes != null && Number.isFinite(maxBytes) && maxBytes >= 0) conditions.push(sql`${estimatedMessageSize} <= ${maxBytes}`);

		const list = await orm(c).select({ ...email, starId: star.starId })
			.from(email)
			.leftJoin(star, and(eq(star.emailId, email.emailId), eq(star.userId, userId)))
			.where(and(...conditions))
			.orderBy(desc(email.emailId))
			.limit(limit)
			.all();

		list.forEach(item => item.isStar = item.starId != null ? 1 : 0);
		await this.emailAddAtt(c, list);
		return list;
	},

	receive(c, params, cidAttList, r2domain) {
		params.content = this.imgReplace(params.content, cidAttList, r2domain)
		return orm(c).insert(email).values({ ...params }).returning().get();
	},

	//邮件发送
	async send(c, params, userId) {

		let {
			accountId, //发送账号id
			name, //发件人名字
			sendType, //发件类型
			emailId, //邮件id，如果是回复邮件会带
			receiveEmail, //收件人邮箱
			text, //邮件纯文本
			content, //邮件内容
			subject, //邮件标题
			attachments = [] //附件
		} = params;

		const { resendTokens, r2Domain, send, domainList } = await settingService.query(c);

		//判断是否关闭发件功能
		if (send === settingConst.send.CLOSE) {
			throw new BizError(t('disabledSend'), 403);
		}

		const userRow = await userService.selectById(c, userId);
		if (!userRow) throw new BizError(t('authExpired'), 401);
		let roleRow = await roleService.selectById(c, userRow.type);

		if (adminUtils.isAdminUser(userRow, c.env.admin)) {
			roleRow = constant.ADMIN_ROLE;
		} else if (!roleRow) {
			throw new BizError(t('roleNotExist'), 403);
		}

		//判断接收方是不是全部为站内邮箱
		if (!Array.isArray(receiveEmail) || !receiveEmail.length) throw new BizError(t('emptyEmail'));
		if (receiveEmail.some(address => typeof address !== 'string' || address.length > 254 || !verifyUtils.isEmail(address))) {
			throw new BizError(t('notEmail'), 400);
		}
		if ([name, subject].some(value => value != null && (typeof value !== 'string' || /[\x00-\x08\x0a-\x1f\x7f\u2028\u2029]/.test(value)))) {
			throw new BizError(t('invalidMailHeader'), 400);
		}
		const allInternal = receiveEmail.every(email => {
			const domain = '@' + emailUtils.getDomain(email);
			return domainList.includes(domain);
		});

		if (!adminUtils.isAdminUser(userRow, c.env.admin)) {

			//发件被禁用
			if (roleRow.sendType === 'ban') {
				throw new BizError(t('bannedSend'), 403);
			}

			//发件被禁用
			if (roleRow.sendType === 'internal' && !allInternal) {
				throw new BizError(t('onlyInternalSend'), 403);
			}

		}

		const accountRow = await accountService.selectById(c, accountId);

		if (!accountRow) {
			throw new BizError(t('senderAccountNotExist'));
		}

		if (accountRow.userId !== userId) {
			throw new BizError(t('sendEmailNotCurUser'));
		}

		if (!adminUtils.isAdminUser(userRow, c.env.admin)) {
			//用户没有这个域名的使用权限
			if(!roleService.hasAvailDomainPerm(roleRow.availDomain, accountRow.email)) {
				throw new BizError(t('noDomainPermSend'),403)
			}

		}

		const domain = emailUtils.getDomain(accountRow.email);
		const resendToken = resendTokens[domain];
		const useCloudflareEmail = !!c.env.email;

		//如果接收方存在站外邮箱，又没有发信服务
		if (!useCloudflareEmail && !resendToken && !allInternal) {
			throw new BizError(t('noSendProvider'));
		}

		//没有发件人名字自动截取
		if (!name) {
			name = emailUtils.getName(accountRow.email);
		}

		let emailRow = {
			messageId: null
		};

		//如果是回复邮件
		if (sendType === 'reply') {

			emailRow = await this.selectById(c, emailId);

			if (!emailRow || emailRow.userId !== userId) {
				throw new BizError(t('notExistEmailReply'));
			}

		}

		if (attachments.length > 10) throw new BizError(t('attLimit'));
		const { imageDataList, html } = await attService.toImageUrlHtml(c, content, userId);
		if (imageDataList.length > 10) throw new BizError(t('imageAttLimit'));

		const images = imageDataList.map(item => ({ ...item, contentId: `<${item.contentId}>` }));
		const emailData = {
			sendEmail: accountRow.email,
			name, subject, text, accountId, userId,
			content: this.imgReplace(html, images, r2Domain),
			status: useCloudflareEmail ? emailConst.status.DELIVERED : emailConst.status.SENT,
			type: emailConst.type.SEND,
			recipient: JSON.stringify(receiveEmail.map(address => ({ address, name: '' })))
		};
		if (sendType === 'reply') {
			emailData.inReplyTo = emailRow.messageId;
			emailData.relation = emailRow.messageId;
		}

		let emailResult;
		let pending = receiveEmail.length;
		const epoch = await userService.reserveSendQuota(c, userId, roleRow, pending);
		try {
			if (!allInternal) {
				const message = {
					name, accountEmail: accountRow.email, receiveEmail, subject, text, html,
					attachments: [...imageDataList, ...attachments], sendType, messageId: emailRow.messageId
				};
				const { data, error } = useCloudflareEmail
					? await this.sendByCloudflareEmail(c, message)
					: await this.sendByResend(resendToken, message);
				if (error) throw new BizError(error.message);
				// 服务商已接受邮件，后续保存发件箱或统计失败也不能退还额度。
				pending = 0;
				emailData.resendEmailId = data?.id;
			}

			emailResult = await orm(c).insert(email).values(emailData).returning().get();
			if (images.length) {
				await attService.saveArticleAtt(c, images, userId, accountId, emailResult.emailId);
			}
			if (attachments.length) {
				await attService.saveSendAtt(c, attachments, userId, accountId, emailResult.emailId);
			}

			const allAttachments = await orm(c).select().from(att).where(eq(att.emailId, emailResult.emailId)).all();
			emailResult.attList = allAttachments.filter(item => item.type === attConst.type.ATT);
			if (allInternal) {
				await this.HandleOnSiteEmail(c, receiveEmail, emailResult, allAttachments, () => { pending--; });
			}
		} catch (error) {
			if (epoch !== null && pending > 0) {
				await userService.refundSendQuota(c, userId, epoch, pending);
			}
			throw error;
		}

		const dateStr = dayjs().format('YYYY-MM-DD');
		let daySendTotal = await c.env.kv.get(kvConst.SEND_DAY_COUNT + dateStr);

		//记录每天发件次数统计
		if (!daySendTotal) {
			await c.env.kv.put(kvConst.SEND_DAY_COUNT + dateStr, JSON.stringify(receiveEmail.length), { expirationTtl: 60 * 60 * 24 });
		} else  {
			daySendTotal = Number(daySendTotal) + receiveEmail.length
			await c.env.kv.put(kvConst.SEND_DAY_COUNT + dateStr, JSON.stringify(daySendTotal), { expirationTtl: 60 * 60 * 24 });
		}

		return [ emailResult ];
	},

	async sendByCloudflareEmail(c, params) {
		const sendForm = {
			from: { email: params.accountEmail, name: params.name },
			to: [...params.receiveEmail],
			subject: params.subject
		};

		if (params.text) {
			sendForm.text = params.text;
		}

		if (params.html) {
			sendForm.html = params.html;
		}

		const attachments = await this.toCloudflareAttachments(params.attachments);
		if (attachments.length > 0) {
			sendForm.attachments = attachments;
		}

		if (params.sendType === 'reply' && params.messageId) {
			sendForm.headers = {
				'in-reply-to': params.messageId,
				'references': params.messageId
			};
		}

		const result = await c.env.email.send(sendForm);

		return {
			data: {
				id: result.messageId
			}
		};
	},

	async sendByResend(resendToken, params) {
		const resend = new Resend(resendToken);

		const sendForm = {
			from: `${params.name} <${params.accountEmail}>`,
			to: [...params.receiveEmail],
			subject: params.subject,
			text: params.text,
			html: params.html,
			attachments: await this.toResendAttachments(params.attachments)
		};

		if (params.sendType === 'reply') {
			sendForm.headers = {
				'in-reply-to': params.messageId,
				'references': params.messageId
			};
		}

		return await resend.emails.send(sendForm);
	},

	async toCloudflareAttachments(attachments) {
		const arrayBufferAttachments = await this.toArrayBufferAttachments(attachments);

		return arrayBufferAttachments.map(attachment => {
			const item = {
				content: attachment.content,
				filename: attachment.filename,
				type: attachment.mimeType || attachment.contentType || attachment.type || 'application/octet-stream',
				disposition: attachment.contentId ? 'inline' : 'attachment'
			};

			if (attachment.contentId) {
				item.contentId = attachment.contentId.replace(/^<|>$/g, '');
			}

			return item;
		});
	},

	async toResendAttachments(attachments = []) {
		const result = [];

		for (const attachment of attachments) {
			const content = await this.toAttachmentBase64(attachment);
			if (!content) {
				continue;
			}

			result.push({
				...attachment,
				content,
				contentType: attachment.contentType || attachment.mimeType || attachment.type || 'application/octet-stream'
			});
		}

		return result;
	},

	async toArrayBufferAttachments(attachments = []) {
		const result = [];

		for (const attachment of attachments) {
			const content = await this.toAttachmentArrayBuffer(attachment);
			if (!content) {
				continue;
			}

			result.push({ ...attachment, content });
		}

		return result;
	},

	async toAttachmentBase64(attachment) {
		let content = attachment.content;

		if (!content) {
			return null;
		}

		if (typeof content === 'string') {
			if (content.startsWith('data:')) {
				content = content.split(',')[1] || content;
			}
			return content.replace(/\s+/g, '');
		}

		const arrayBuffer = await this.toAttachmentArrayBuffer(attachment);
		if (!arrayBuffer) {
			return null;
		}

		const bytes = new Uint8Array(arrayBuffer);
		let binary = '';

		for (let i = 0; i < bytes.length; i += 0x8000) {
			binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
		}

		return btoa(binary);
	},

	async toAttachmentArrayBuffer(attachment) {
		let content = attachment.content;

		if (!content) {
			return null;
		}

		if (content instanceof ArrayBuffer) {
			return content;
		}

		if (content instanceof Uint8Array) {
			return content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength);
		}

		if (typeof content === 'string') {
			if (content.startsWith('data:')) {
				content = content.split(',')[1] || content;
			}
			return fileUtils.base64ToUint8Array(content.replace(/\s+/g, '')).buffer;
		}

		return content;
	},

	//处理站内邮件发送
	async HandleOnSiteEmail(c, receiveEmail, sendEmailData, attList, onDelivered) {

		const { noRecipient  } = await settingService.query(c);

		//查询所有收件人账号信息
		let accountList = await orm(c).select().from(account).where(inArray(account.email, receiveEmail)).all();

		//查询所有收件人权限身份
		const userIds = accountList.map(accountRow => accountRow.userId);
		const blocked = await blockedSenders.blockedRecipients(c.env.db, userIds, sendEmailData.sendEmail);
		let roleList = await roleService.selectByUserIds(c, userIds);

		//封装数据库准备保存到数据库
		const emailDataList = [];

		for (const email of receiveEmail) {

			//把发件人邮件改成收件
			const emailValues = {...sendEmailData}
			emailValues.status = emailConst.status.RECEIVE;
			emailValues.type = emailConst.type.RECEIVE;
			emailValues.toEmail = email;
			emailValues.toName = emailUtils.getName(email);
			emailValues.emailId = null;

			const accountRow = accountList.find(accountRow => accountRow.email === email);

			//如果收件人存在就把邮件信息改成收件人的
			if (accountRow) {

				//设置给收件人保存
				emailValues.userId = accountRow.userId;
				emailValues.accountId = accountRow.accountId;
				emailValues.type = emailConst.type.RECEIVE;
				emailValues.status = emailConst.status.RECEIVE;
				if (blocked.has(accountRow.userId)) {
					emailValues.isDel = isDel.DELETE;
					emailValues.deleteTime = sql`CURRENT_TIMESTAMP`;
					emailValues.recycleReason = recycleReasonConst.BLACKLIST;
				}

				const roleRow = roleList.find(roleRow => roleRow.userId === accountRow.userId);

				let { banEmail, availDomain } = roleRow;

				//如果收件人没有这个域名的使用权限和有邮件拦截，就把邮件改为拒收状态
				if (!adminUtils.isAdminUser({ email, type: roleRow.userType }, c.env.admin)) {

					if (!roleService.hasAvailDomainPerm(availDomain, email)) {
						emailValues.status = emailConst.status.BOUNCED;
						emailValues.message = `The recipient <${email}> is not authorized to use this domain.`;
					} else if(roleService.isBanEmail(banEmail, sendEmailData.sendEmail)) {
						emailValues.status = emailConst.status.BOUNCED;
						emailValues.message = `The recipient <${email}> is disabled from receiving emails.`;
					}

				}

				emailDataList.push(emailValues);

			} else {

				//设置无收件人邮件信息
				emailValues.userId = 0;
				emailValues.accountId = 0;
				emailValues.type = emailConst.type.RECEIVE;
				emailValues.status = emailConst.status.NOONE;

				//如果无人收件关闭改为拒收
				if (noRecipient === settingConst.noRecipient.CLOSE) {
					emailValues.status = emailConst.status.BOUNCED;
					emailValues.message = `Recipient not found: <${email}>`;
				}

				emailDataList.push(emailValues);

			}

		}

		//保存邮件
		const receiveEmailList = emailDataList.filter(emailRow => emailRow.status === emailConst.status.RECEIVE || emailRow.status === emailConst.status.NOONE);

		for (const emailData of receiveEmailList) {

			const emailRow = await orm(c).insert(email).values(emailData).returning().get();
			onDelivered();

			//设置附件保存
			for (const attRow of attList) {
				const attValues = {...attRow};
				attValues.emailId = emailRow.emailId;
				attValues.accountId = emailRow.accountId;
				attValues.userId = emailRow.userId;
				attValues.attId = null;
				await orm(c).insert(att).values(attValues).run();
			}

		}

		const bouncedEmail = emailDataList.find(emailRow => emailRow.status === emailConst.status.BOUNCED);


		let status = emailConst.status.DELIVERED;
		let message = ''
		//如果有拒收邮件，就把发件人的邮件改成拒收
		if (bouncedEmail) {
			const messageJson = { message: bouncedEmail.message };
			message = JSON.stringify(messageJson);
			status = emailConst.status.BOUNCED;
		}

		await orm(c).update(email).set({ status, message: message }).where(eq(email.emailId, sendEmailData.emailId)).run();

	},

	imgReplace(content, cidAttList, r2domain) {

		if (!content) {
			return ''
		}

		const { document } = parseHTML(content);

		const images = Array.from(document.querySelectorAll('img'));

		const useAtts = []

		for (const img of images) {

			const src = img.getAttribute('src');
			if (src && src.startsWith('cid:') && cidAttList) {

				const cid = src.replace(/^cid:/, '');
				const attCidIndex = cidAttList.findIndex(cidAtt => cidAtt.contentId.replace(/^<|>$/g, '') === cid);

				if (attCidIndex > -1) {
					const cidAtt = cidAttList[attCidIndex];
					img.setAttribute('src', '{{domain}}' + cidAtt.key);
					useAtts.push(cidAtt)
				}

			}

			r2domain = domainUtils.toOssDomain(r2domain)

			if (r2domain && src?.startsWith(r2domain + '/attachments/')) {
				img.setAttribute('src', src.replace(r2domain + '/', '{{domain}}'));
			}

		}

		useAtts.forEach(att => {
			att.type = attConst.type.EMBED
		})

		return document.toString();
	},

	selectById(c, emailId) {
		return orm(c).select().from(email).where(
			and(eq(email.emailId, emailId),
				eq(email.isDel, isDel.NORMAL)))
			.get();
	},

	async latest(c, params, userId) {
		let { emailId, accountId, allReceive } = params;
		allReceive = Number(allReceive);

		if (isNaN(allReceive)) {
			let accountRow = await accountService.selectById(c, accountId);
			allReceive = accountRow.allReceive;
		}

		let list = await orm(c).select({...email}).from(email)
			.leftJoin(
				account,
				eq(account.accountId, email.accountId)
			)
			.where(
				and(
					gt(email.emailId, emailId),
					eq(email.userId, userId),
					eq(email.isDel, isDel.NORMAL),
					eq(account.isDel, isDel.NORMAL),
					allReceive ? eq(1,1) : eq(email.accountId, accountId),
					eq(email.type, emailConst.type.RECEIVE)
				))
			.orderBy(desc(email.emailId))
			.limit(20);

		await this.emailAddAtt(c, list);

		return list;
	},

	async physicsDelete(c, params) {
		await this.removeEmailData(c, matchEmailIds(params.emailIds));
	},

	updateEmailStatus(c, params) {
		const { status, resendEmailId, message } = params;
		return orm(c).update(email).set({
			status: status,
			message: message
		}).where(eq(email.resendEmailId, resendEmailId)).returning().get();
	},

	async selectUserEmailCountList(c, userIds, type, del = isDel.NORMAL) {
		const result = await orm(c)
			.select({
				userId: email.userId,
				count: count(email.emailId)
			})
			.from(email)
			.where(and(
				inArray(email.userId, userIds),
				eq(email.type, type),
				eq(email.isDel, del),
				ne(email.status, emailConst.status.SAVING),
			))
			.groupBy(email.userId);
		return result;
	},

	async allList(c, params) {

		let { emailId, size, name, subject, accountEmail, userEmail, type, timeSort } = params;

		size = Number(size);

		emailId = Number(emailId);
		timeSort = Number(timeSort);

		if (size > 50) {
			size = 50;
		}

		if (!emailId) {

			if (timeSort) {
				emailId = 0;
			} else {
				emailId = 9999999999;
			}

		}

		const conditions = [];

		if (type === 'send') {
			conditions.push(eq(email.type, emailConst.type.SEND));
		}

		if (type === 'receive') {
			conditions.push(eq(email.type, emailConst.type.RECEIVE));
		}

		if (type === 'delete') {
			conditions.push(eq(email.isDel, isDel.DELETE));
		}

		if (type === 'noone') {
			conditions.push(eq(email.status, emailConst.status.NOONE));
		}

		if (userEmail) {
			conditions.push(sql`${user.email} COLLATE NOCASE LIKE ${'%'+ userEmail + '%'}`);
		}

		if (accountEmail) {
			conditions.push(
				or(
					sql`${email.toEmail} COLLATE NOCASE LIKE ${'%'+ accountEmail + '%'}`,
					sql`${email.sendEmail} COLLATE NOCASE LIKE ${'%'+ accountEmail + '%'}`,
				)
			)
		}

		if (name) {
			conditions.push(sql`${email.name} COLLATE NOCASE LIKE ${'%'+ name + '%'}`);
		}

		if (subject) {
			conditions.push(sql`${email.subject} COLLATE NOCASE LIKE ${'%'+ subject + '%'}`);
		}

		conditions.push(ne(email.status, emailConst.status.SAVING));

		const countConditions = [...conditions];

		if (timeSort) {
			conditions.unshift(gt(email.emailId, emailId));
		} else {
			conditions.unshift(lt(email.emailId, emailId));
		}

		const query = orm(c).select({ ...adminMailColumns, userEmail: user.email })
			.from(email)
			.leftJoin(user, eq(email.userId, user.userId))
			.where(and(...conditions));

		const queryCount = orm(c).select({ total: count() })
			.from(email)
			.leftJoin(user, eq(email.userId, user.userId))
			.where(and(...countConditions));

		if (timeSort) {
			query.orderBy(asc(email.emailId));
		} else {
			query.orderBy(desc(email.emailId));
		}

		const listQuery = query.limit(size).all();
		const totalQuery = queryCount.get();
		const latestEmailQuery = orm(c).select(adminMailColumns).from(email)
			.where(and(
				eq(email.type, emailConst.type.RECEIVE),
				ne(email.status, emailConst.status.SAVING)
			))
			.orderBy(desc(email.emailId)).limit(1).get();

		let [list, totalRow, latestEmail] = await Promise.all([listQuery, totalQuery, latestEmailQuery]);

		await this.emailAddAtt(c, list);

		if (!latestEmail) {
			latestEmail = {
				emailId: 0,
				accountId: 0,
				userId: 0,
			}
		}

		return { list: list, total: totalRow.total, latestEmail };
	},

	async allEmailLatest(c, params) {

		const { emailId } = params;

		let list = await orm(c).select({ ...adminMailColumns, userEmail: user.email }).from(email)
			.leftJoin(user, eq(email.userId, user.userId))
			.where(
				and(
					gt(email.emailId, emailId),
					eq(email.type, emailConst.type.RECEIVE),
					ne(email.status, emailConst.status.SAVING)
				))
			.orderBy(desc(email.emailId))
			.limit(20);

		await this.emailAddAtt(c, list);

		return list;
	},

	async emailAddAtt(c, list) {

		const emailIds = list.map(item => item.emailId);

		if (emailIds.length > 0) {

			const attList = await attService.selectByEmailIds(c, emailIds);

			list.forEach(emailRow => {
				const atts = attList.filter(attRow => attRow.emailId === emailRow.emailId);
				emailRow.attList = atts;
			});
		}
	},

	async completeReceive(c, status, emailId, moveToRecycle = false, recycleReason = null) {
		return await orm(c).update(email).set({
			isDel: moveToRecycle ? isDel.DELETE : isDel.NORMAL,
			deleteTime: moveToRecycle ? sql`CURRENT_TIMESTAMP` : null,
			recycleReason: moveToRecycle ? recycleReason : null,
			status: status
		}).where(eq(email.emailId, emailId)).returning().get();
	},

	async completeReceiveAll(c) {
		await c.env.db.prepare(`UPDATE email as e SET status = ${emailConst.status.RECEIVE} WHERE status = ${emailConst.status.SAVING} AND EXISTS (SELECT 1 FROM account WHERE account_id = e.account_id)`).run();
		await c.env.db.prepare(`UPDATE email as e SET status = ${emailConst.status.NOONE} WHERE status = ${emailConst.status.SAVING} AND NOT EXISTS (SELECT 1 FROM account WHERE account_id = e.account_id)`).run();
	},

	async batchDelete(c, params) {
		let { sendName, sendEmail, toEmail, subject, startTime, endTime, type  } = params

		let right = type === 'left' || type === 'include'
		let left = type === 'include'

		const conditions = []

		if (sendName) {
			conditions.push(like(email.name,`${left ? '%' : ''}${sendName}${right ? '%' : ''}`))
		}

		if (subject) {
			conditions.push(like(email.subject,`${left ? '%' : ''}${subject}${right ? '%' : ''}`))
		}

		if (sendEmail) {
			conditions.push(like(email.sendEmail,`${left ? '%' : ''}${sendEmail}${right ? '%' : ''}`))
		}

		if (toEmail) {
			conditions.push(like(email.toEmail,`${left ? '%' : ''}${toEmail}${right ? '%' : ''}`))
		}

		if (startTime && endTime) {
			conditions.push(gte(email.createTime,`${startTime}`))
			conditions.push(lte(email.createTime,`${endTime}`))
		}

		if (conditions.length === 0) {
			return;
		}

		await this.removeEmailData(c, and(...conditions));
	},

	async physicsDeleteByAccountId(c, accountId) {
		await this.removeEmailData(c, eq(email.accountId, accountId));
	},

	async read(c, params, userId) {
		const { emailIds } = params;
		await orm(c).update(email).set({ unread: emailConst.unread.READ }).where(and(eq(email.userId, userId), inArray(email.emailId, emailIds)));
	}
};

export default emailService;

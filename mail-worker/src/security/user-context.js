import { getSession } from './session-service';

const userContext = {
	getUserId(c) {
		return c.get('user').userId;
	},

	getUser(c) {
		return c.get('user');
	},

	async getToken(c) {
		return c.get('sessionToken') || (await getSession(c))?.token;
	},
};
export default userContext;

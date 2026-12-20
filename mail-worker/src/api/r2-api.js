import app from '../hono/hono';
import { publicAsset, privateFile } from '../service/file-access-service';

app.get('/oss/*', c => publicAsset(c, c.req.path.slice('/oss/'.length)));

app.get('/email/attachment', c => privateFile(c, Number(c.req.query('emailId')), c.req.query('key')));

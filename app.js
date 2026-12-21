import { createApp } from './server.js'
import { redisClient } from "./redisClient.js";

(async () => {
  const client = await redisClient();

  const port = process.env.PORT || 3000;
  const app = createApp(client);

  app.listen(port);
  console.log(`listening on port ${port}`);
})();

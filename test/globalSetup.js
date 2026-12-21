import { GenericContainer, Wait } from 'testcontainers'

const IMAGE = process.env.REDIS_IMAGE || 'redislabs/rejson:latest'

export default async function setup({ provide }) {
  if (process.env.TEST_REDIS_URL) {
    provide('redisUrl', process.env.TEST_REDIS_URL)
    return
  }

  let container
  try {
    container = await new GenericContainer(IMAGE)
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/i))
      .start()
  } catch (error) {
    throw new Error(
      `Could not start Redis test container (${IMAGE}). Is Docker running?\n` +
      `Alternatively set TEST_REDIS_URL to an existing Redis with the JSON module.\n${error.message}`
    )
  }

  provide('redisUrl', `redis://${container.getHost()}:${container.getMappedPort(6379)}`)

  return async () => {
    await container.stop()
  }
}

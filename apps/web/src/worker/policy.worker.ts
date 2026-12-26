import { OBSTACLE_COURSE_CONFIGURATION } from '@traitverse/content/catalog/index'
import { trainTabularQPolicy } from '@traitverse/core/learning/policies/trainer'

self.onmessage = () => {
  const artifact = trainTabularQPolicy({
    config: OBSTACLE_COURSE_CONFIGURATION, trainingSeeds: [41, 42],
    rotations: [0], maxEpisodes: 2, maxTicksPerEpisode: 120,
  })
  self.postMessage(artifact)
}

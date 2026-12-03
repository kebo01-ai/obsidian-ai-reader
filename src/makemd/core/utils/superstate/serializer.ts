import { PathState, WorkerJobType } from "shared/types/PathState";

export const serializePathState = (pathState: PathState) => {
    return JSON.stringify(pathState);
}

export const stringifyJob = (job: WorkerJobType) => JSON.stringify([job.type, job.path, job.payload])
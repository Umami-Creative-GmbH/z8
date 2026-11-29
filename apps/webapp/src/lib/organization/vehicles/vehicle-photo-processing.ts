import "server-only";

/** Vehicle photos use the shared private photo pipeline (#2104 factored it out). */
export {
	PhotoInputError as VehiclePhotoInputError,
	processPhoto as processVehiclePhoto,
	readPhotoBody,
} from "@/lib/storage/private-photo-processing";

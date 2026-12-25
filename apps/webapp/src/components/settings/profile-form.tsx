"use client";

import {
	IconCalendar,
	IconCamera,
	IconGenderBigender,
	IconGenderFemale,
	IconGenderMale,
	IconLoader2,
	IconRefresh,
	IconTrash,
} from "@tabler/icons-react";
import {
	type FormAsyncValidateOrFn,
	type FormValidateOrFn,
	type ReactFormExtendedApi,
	useForm,
} from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useStore } from "@tanstack/react-store";
import { useTranslate } from "@tolgee/react";
import { useEffect, useRef, useState, useCallback } from "react";
import { toast } from "sonner";
import { Temporal } from "temporal-polyfill";
import { getCurrentEmployee } from "@/app/[locale]/(app)/approvals/actions";
import {
	updateProfileDetails,
	updateProfileImage,
} from "@/app/[locale]/(app)/settings/profile/actions";
import { useViewRefresh } from "@/components/providers/view-refresh-provider";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
	TFormControl,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { UserAvatar } from "@/components/user-avatar";
import { useFormattingLocale } from "@/hooks/use-formatting-locale";
import { useImageUpload } from "@/hooks/use-image-upload";
import { useAvatarDirectory } from "@/lib/avatar/use-avatar-identity";
import {
	birthdayValueToCalendarDate,
	calendarDateToBirthdayString,
	formatBirthdayDate,
} from "@/lib/datetime/birthday";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { queryKeys, useEmployeeClockStatuses } from "@/lib/query";
import { cn } from "@/lib/utils";
import { validateStructuredProfileNameField } from "@/lib/validations/profile";
import { useRouter } from "@/navigation";

const PRONOUN_PRESETS = ["she/her", "he/him", "they/them"] as const;
const CUSTOM_PRONOUN_VALUE = "__custom__";

interface ProfileFormProps {
	user: {
		id: string;
		name: string;
		email: string;
		firstName?: string | null;
		lastName?: string | null;
		image?: string | null;
		helpImproveProduct?: boolean | null;
	};
}

const BIRTHDAY_START_MONTH = new Date(1940, 0);
const BIRTHDAY_DEFAULT_MONTH = new Date(2000, 0);

function validatePronouns(
	value: string,
	t: ReturnType<typeof useTranslate>["t"],
) {
	return value.trim().length > 50
		? t(
				"validation.pronounsMaxLength",
				"Pronouns must be 50 characters or less",
			)
		: undefined;
}

type ProfileFormValues = {
	image: string;
	firstName: string;
	lastName: string;
	gender: "" | "male" | "female" | "other";
	pronouns: string;
	birthday: Date | null;
	helpImproveProduct: boolean;
};

type ProfileFormApi = ReactFormExtendedApi<
	ProfileFormValues,
	FormValidateOrFn<ProfileFormValues> | undefined,
	FormValidateOrFn<ProfileFormValues> | undefined,
	FormAsyncValidateOrFn<ProfileFormValues> | undefined,
	FormValidateOrFn<ProfileFormValues> | undefined,
	FormAsyncValidateOrFn<ProfileFormValues> | undefined,
	FormValidateOrFn<ProfileFormValues> | undefined,
	FormAsyncValidateOrFn<ProfileFormValues> | undefined,
	FormValidateOrFn<ProfileFormValues> | undefined,
	FormAsyncValidateOrFn<ProfileFormValues> | undefined,
	FormAsyncValidateOrFn<ProfileFormValues> | undefined,
	unknown
>;

type TranslationFunction = ReturnType<typeof useTranslate>["t"];

function useProfileEditor({ user }: ProfileFormProps) {
	const { t } = useTranslate();
	const { refresh } = useRouter();
	const queryClient = useQueryClient();
	const avatarDirectory = useAvatarDirectory();
	const [isInitialLoading, setIsInitialLoading] = useState(true);
	const [currentEmployeeId, setCurrentEmployeeId] = useState<string | null>(
		null,
	);
	const [today] = useState(() => new Date(Temporal.Now.instant().toString()));
	const presence = useEmployeeClockStatuses(
		currentEmployeeId ? [currentEmployeeId] : [],
		{
			polling: false,
		},
	);
	const defaultValues: ProfileFormValues = {
		image: user.image || "",
		firstName: user.firstName || "",
		lastName: user.lastName || "",
		gender: "",
		pronouns: "",
		birthday: null,
		helpImproveProduct: user.helpImproveProduct ?? true,
	};

	const form = useForm({
		defaultValues,
		onSubmitInvalid: ({ formApi }) => {
			for (const fieldName of ["firstName", "lastName", "pronouns"] as const) {
				if (formApi.getFieldMeta(fieldName)?.errors.length) {
					document
						.querySelector<HTMLInputElement>(`input[name="${fieldName}"]`)
						?.focus();
					break;
				}
			}
		},
		onSubmit: async ({ value }) => {
			try {
				const profileResult = await updateProfileDetails({
					firstName: value.firstName,
					lastName: value.lastName,
					gender: value.gender || null,
					pronouns: value.pronouns || null,
					birthday: calendarDateToBirthdayString(value.birthday),
					image: value.image || null,
					helpImproveProduct: value.helpImproveProduct,
				});

				if (profileResult.success) {
					toast.success(
						t("settings.profile.updateSuccess", "Profile updated successfully"),
					);
					await Promise.all([
						queryClient.invalidateQueries({
							queryKey: queryKeys.profile.current(),
						}),
						queryClient.invalidateQueries({
							queryKey: queryKeys.employees.all,
						}),
					]);
					if (form.store.state.values === value) form.reset(value, { keepDefaultValues: true });
					refresh();
					return;
				}

				toast.error(
					actionErrorMessage(t, profileResult, {}, [
						"settings.profile.updateFailed",
						"Failed to update profile",
					]),
				);
			} catch {
				toast.error(
					t("settings.profile.updateFailed", "Failed to update profile"),
				);
			}
		},
	});

	const validateFirstName = (value: string) =>
		validateStructuredProfileNameField("firstName", {
			firstName: value,
			lastName: form.store.state.values.lastName,
		});

	const validateLastName = (value: string) =>
		validateStructuredProfileNameField("lastName", {
			firstName: form.store.state.values.firstName,
			lastName: value,
		});
	const avatarImage = useStore(form.store, (state) => state.values.image);
	const selectedGender = useStore(form.store, (state) => state.values.gender);
	const selectedBirthday = useStore(
		form.store,
		(state) => state.values.birthday,
	);
	const firstName = useStore(form.store, (state) => state.values.firstName);
	const lastName = useStore(form.store, (state) => state.values.lastName);
	const isSubmitting = useStore(form.store, (state) => state.isSubmitting);
	const displayName =
		[firstName, lastName].filter(Boolean).join(" ").trim() || user.name;

	// Avatar update mutation (for saving URL to user profile after upload)
	const avatarUpdateMutation = useMutation({
		mutationFn: (data: { image: string | null }) => updateProfileImage(data),
		onSuccess: (result) => {
			if (result.success) {
				toast.success(
					t("settings.profile.avatarUploaded", "Avatar uploaded successfully"),
				);
				avatarDirectory?.refreshPerson(user.id);
				void Promise.all([
					queryClient.invalidateQueries({
						queryKey: queryKeys.profile.current(),
					}),
					queryClient.invalidateQueries({ queryKey: queryKeys.employees.all }),
				]);
			} else {
				toast.error(
					actionErrorMessage(t, result, {}, [
						"settings.profile.avatarSaveFailed",
						"Failed to save avatar",
					]),
				);
			}
		},
		onError: () => {
			toast.error(
				t("settings.profile.avatarSaveFailed", "Failed to save avatar"),
			);
		},
	});

	// Image upload hook
	const {
		addFile,
		progress: uploadProgress,
		isUploading: isUploadingAvatar,
		previewUrl,
	} = useImageUpload({
		uploadType: "avatar",
		onSuccess: (imageUrl) => {
			form.setFieldValue("image", imageUrl);

			avatarUpdateMutation.mutate({ image: imageUrl });
		},
		onError: (error) => {
			toast.error(
				error?.message ||
					t("settings.profile.avatarUploadFailed", "Failed to upload avatar"),
			);
		},
	});

	// Load employee personal info
	const profileLoadGeneration = useRef(0);
	const hasLoadedEmployeeData = useRef(false);
	// Only a failed first load blocks editing: saving empty personal fields would clear the stored ones.
	const [initialLoadFailed, setInitialLoadFailed] = useState(false);

	const runLoadEmployeeData = useCallback(async () => {
		const generation = ++profileLoadGeneration.current;
		const emp = await getCurrentEmployee().catch((error: unknown) => {
			if (generation === profileLoadGeneration.current) setIsInitialLoading(false);
			throw error;
		});

		if (generation !== profileLoadGeneration.current) {
			return;
		}

		if (!form.store.state.isDirty) {
			form.reset(
				{
					image: user.image || "",
					firstName: user.firstName || "",
					lastName: user.lastName || "",
					gender: (emp?.gender as ProfileFormValues["gender"] | null) || "",
					pronouns: emp?.pronouns || "",
					birthday: birthdayValueToCalendarDate(emp?.birthday),
					helpImproveProduct: user.helpImproveProduct ?? true,
				},
				{ keepDefaultValues: true },
			);
		}
		setCurrentEmployeeId(emp?.id ?? null);
		hasLoadedEmployeeData.current = true;
		setInitialLoadFailed(false);
		setIsInitialLoading(false);
	}, [form, user.firstName, user.helpImproveProduct, user.image, user.lastName]);

	const loadEmployeeDataReportingFailure = useCallback(() => {
		void runLoadEmployeeData().catch(() => {
			if (!hasLoadedEmployeeData.current) setInitialLoadFailed(true);
			toast.error(t("settings.profile.loadFailed", "Failed to load profile"));
		});
	}, [runLoadEmployeeData, t]);

	useViewRefresh(runLoadEmployeeData);
	useEffect(() => {
		loadEmployeeDataReportingFailure();
		return () => {
			profileLoadGeneration.current += 1;
		};
	}, [loadEmployeeDataReportingFailure]);

	const retryInitialLoad = () => {
		setInitialLoadFailed(false);
		setIsInitialLoading(true);
		loadEmployeeDataReportingFailure();
	};

	// Create ref for file input
	const inputRef = useRef<HTMLInputElement>(null);

	// Handle file input change
	const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		const files = e.target.files;
		if (files && files.length > 0) {
			addFile(files[0]);
			// Reset input so the same file can be selected again
			e.target.value = "";
		}
	};

	// Avatar removal mutation
	const removeAvatarMutation = useMutation({
		mutationFn: () => updateProfileImage({ image: null }),
		onMutate: () => {
			const previousImage = form.store.state.values.image;
			form.setFieldValue("image", "");
			return { previousImage };
		},
		onSuccess: (result) => {
			if (result.success) {
				toast.success(
					t("settings.profile.avatarRemoved", "Avatar removed successfully"),
				);
				avatarDirectory?.refreshPerson(user.id);
				queryClient.invalidateQueries({
					queryKey: queryKeys.profile.current(),
				});
				refresh(); // Refresh to update server components (sidebar)
			} else {
				toast.error(
					actionErrorMessage(t, result, {}, [
						"settings.profile.avatarRemoveFailed",
						"Failed to remove avatar",
					]),
				);
			}
		},
		onError: (_error, _vars, context) => {
			if (context?.previousImage) {
				form.setFieldValue("image", context.previousImage);
			}
			toast.error(
				t("settings.profile.avatarRemoveFailed", "Failed to remove avatar"),
			);
		},
	});
	return {
		t,
		isInitialLoading,
		currentEmployeeId,
		today,
		presence,
		form,
		validateFirstName,
		validateLastName,
		avatarImage,
		selectedGender,
		selectedBirthday,
		isSubmitting,
		displayName,
		uploadProgress,
		isUploadingAvatar,
		previewUrl,
		initialLoadFailed,
		retryInitialLoad,
		inputRef,
		handleFileInputChange,
		removeAvatarMutation,
	};
}

export function ProfileForm(props: ProfileFormProps) {
	const { user } = props;
	const {
		t,
		isInitialLoading,
		currentEmployeeId,
		today,
		presence,
		form,
		validateFirstName,
		validateLastName,
		avatarImage,
		selectedGender,
		selectedBirthday,
		isSubmitting,
		displayName,
		uploadProgress,
		isUploadingAvatar,
		previewUrl,
		initialLoadFailed,
		retryInitialLoad,
		inputRef,
		handleFileInputChange,
		removeAvatarMutation,
	} = useProfileEditor(props);

	return (
		<div className="space-y-6">
			{/* Profile Information Section */}
			<Card layout="split">
				<CardHeader>
					<CardTitle>{t("settings.profile.information", "Profile Information")}</CardTitle>
					<CardDescription>
						{t(
							"settings.profile.informationDescription",
							"Update your personal information and profile picture",
						)}
					</CardDescription>
				</CardHeader>
				<CardContent>
					{isInitialLoading ? (
						<ProfileFormSkeleton />
					) : initialLoadFailed ? (
						<div className="flex flex-col items-start gap-3" role="alert">
							<p className="text-sm">
								{t(
									"settings.profile.loadFailedDetail",
									"Your profile could not be loaded, so it cannot be edited right now. Try again.",
								)}
							</p>
							<Button type="button" variant="outline" onClick={retryInitialLoad}>
								<IconRefresh className="size-4" aria-hidden="true" />
								{t("common.retry", "Retry")}
							</Button>
						</div>
					) : (
						<ProfileEditor
							avatarImage={avatarImage}
							currentEmployeeId={currentEmployeeId}
							displayName={displayName}
							form={form}
							handleFileInputChange={handleFileInputChange}
							inputRef={inputRef}
							isSubmitting={isSubmitting}
							isUploadingAvatar={isUploadingAvatar}
							presence={presence}
							previewUrl={previewUrl}
							removeAvatar={() => removeAvatarMutation.mutate()}
							removeAvatarPending={removeAvatarMutation.isPending}
							selectedBirthday={selectedBirthday}
							selectedGender={selectedGender}
							t={t}
							today={today}
							uploadProgress={uploadProgress}
							user={user}
							validateFirstName={validateFirstName}
							validateLastName={validateLastName}
						/>
					)}
				</CardContent>
			</Card>
		</div>
	);
}

function ProfileFormSkeleton() {
	return (
		<div className="space-y-6">
			<div className="space-y-4">
				<Skeleton className="h-4 w-24" />
				<div className="flex flex-col items-start gap-6 @2xl/main:flex-row @2xl/main:items-center">
					<Skeleton className="size-24 rounded-full" />
					<div className="flex-1 space-y-2">
						<div className="flex items-center gap-2">
							<Skeleton className="h-9 w-32" />
						</div>
						<Skeleton className="h-4 w-64" />
					</div>
				</div>
			</div>
			<div className="grid gap-4 @2xl/main:grid-cols-2">
				<div className="space-y-2">
					<Skeleton className="h-4 w-20" />
					<Skeleton className="h-10 w-full" />
				</div>
				<div className="space-y-2">
					<Skeleton className="h-4 w-20" />
					<Skeleton className="h-10 w-full" />
				</div>
			</div>
			<div className="space-y-2">
				<Skeleton className="h-4 w-12" />
				<Skeleton className="h-10 w-full" />
				<Skeleton className="h-4 w-40" />
			</div>
			<div className="border-t pt-6 space-y-6">
				<Skeleton className="h-6 w-40" />
				<div className="grid gap-4 @2xl/main:grid-cols-2">
					<div className="space-y-2">
						<Skeleton className="h-4 w-20" />
						<Skeleton className="h-10 w-full" />
					</div>
					<div className="space-y-2">
						<Skeleton className="h-4 w-20" />
						<Skeleton className="h-10 w-full" />
					</div>
				</div>
				<div className="space-y-2">
					<Skeleton className="h-4 w-16" />
					<div className="grid grid-cols-3 gap-3">
						<Skeleton className="h-20 w-full rounded-lg" />
						<Skeleton className="h-20 w-full rounded-lg" />
						<Skeleton className="h-20 w-full rounded-lg" />
					</div>
				</div>
				<div className="space-y-2">
					<Skeleton className="h-4 w-16" />
					<Skeleton className="h-10 w-full" />
					<Skeleton className="h-4 w-56" />
				</div>
			</div>
			<Skeleton className="h-10 w-32" />
		</div>
	);
}

function ProfileUploadProgress({
	progress,
	t,
}: {
	progress: number;
	t: TranslationFunction;
}) {
	return (
		<div className="space-y-1">
			<Progress value={progress} className="h-2" />
			<p className="text-xs text-muted-foreground">
				{t("settings.profile.uploading", "Uploading")} {progress}%
			</p>
		</div>
	);
}

function ProfileEmail({ email, t }: { email: string; t: TranslationFunction }) {
	return (
		<div className="max-w-md space-y-2">
			<Label htmlFor="email">{t("settings.profile.email", "Email")}</Label>
			<Input
				id="email"
				name="email"
				type="email"
				autoComplete="email"
				spellCheck={false}
				value={email}
				disabled
				className="bg-muted"
			/>
			<p className="text-muted-foreground text-sm">
				{t("settings.profile.emailReadonly", "Email cannot be changed")}
			</p>
		</div>
	);
}

function ProfilePersonalInformation({
	form,
	isSubmitting,
	selectedBirthday,
	selectedGender,
	t,
	today,
}: {
	form: ProfileFormApi;
	isSubmitting: boolean;
	selectedBirthday: Date | null;
	selectedGender: ProfileFormValues["gender"];
	t: TranslationFunction;
	today: Date;
}) {
	return (
		<div className="border-t pt-6 space-y-6">
			<h3 className="text-lg font-medium">
				{t("settings.profile.personalInformation", "Personal Information")}
			</h3>
			<ProfileGenderField
				form={form}
				isSubmitting={isSubmitting}
				selectedGender={selectedGender}
				t={t}
			/>
			<ProfilePronounsField form={form} isSubmitting={isSubmitting} t={t} />
			<ProfileBirthdayField
				form={form}
				selectedBirthday={selectedBirthday}
				t={t}
				today={today}
			/>
		</div>
	);
}

interface ProfileAvatarAndNamesProps {
	avatarImage: string;
	currentEmployeeId: string | null;
	displayName: string;
	form: ProfileFormApi;
	handleFileInputChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
	inputRef: React.RefObject<HTMLInputElement | null>;
	isSubmitting: boolean;
	isUploadingAvatar: boolean;
	presence: ReturnType<typeof useEmployeeClockStatuses>;
	previewUrl: string | null;
	removeAvatar: () => void;
	removeAvatarPending: boolean;
	t: TranslationFunction;
	user: ProfileFormProps["user"];
	validateFirstName: (value: string) => string | undefined;
	validateLastName: (value: string) => string | undefined;
}

interface ProfileEditorProps extends ProfileAvatarAndNamesProps {
	selectedBirthday: Date | null;
	selectedGender: ProfileFormValues["gender"];
	today: Date;
	uploadProgress: number;
}

function ProfileEditor(props: ProfileEditorProps) {
	const {
		form,
		isSubmitting,
		isUploadingAvatar,
		selectedBirthday,
		selectedGender,
		t,
		today,
		uploadProgress,
		user,
	} = props;

	return (
		<form action={() => form.handleSubmit()} className="space-y-6">
			<ProfileAvatarAndNames {...props} />
			{isUploadingAvatar && (
				<ProfileUploadProgress progress={uploadProgress} t={t} />
			)}
			<ProfileEmail email={user.email} t={t} />
			<ProfilePersonalInformation
				form={form}
				isSubmitting={isSubmitting}
				selectedBirthday={selectedBirthday}
				selectedGender={selectedGender}
				t={t}
				today={today}
			/>
			<ProfileImprovementPreference
				form={form}
				isSubmitting={isSubmitting}
				t={t}
			/>
			<Button type="submit" disabled={isSubmitting}>
				{isSubmitting ? (
					<>
						<IconLoader2 className="mr-2 size-4 animate-spin" />
						{t("settings.profile.saving", "Saving…")}
					</>
				) : (
					t("settings.profile.updateProfile", "Update Profile")
				)}
			</Button>
		</form>
	);
}

function ProfileAvatarAndNames({
	avatarImage,
	currentEmployeeId,
	displayName,
	form,
	handleFileInputChange,
	inputRef,
	isSubmitting,
	isUploadingAvatar,
	presence,
	previewUrl,
	removeAvatar,
	removeAvatarPending,
	t,
	user,
	validateFirstName,
	validateLastName,
}: ProfileAvatarAndNamesProps) {
	return (
		<div className="flex flex-col gap-6 @2xl/main:flex-row @2xl/main:items-start">
			<input
				ref={inputRef}
				type="file"
				accept="image/*"
				className="hidden"
				aria-label={t(
					"settings.profile.uploadProfilePicture",
					"Upload profile picture",
				)}
				onChange={handleFileInputChange}
			/>
			<div className="relative mx-auto shrink-0 @2xl/main:mx-0 @2xl/main:mt-7">
				<UserAvatar
					seed={user.id}
					image={previewUrl || avatarImage || undefined}
					name={displayName}
					size="xl"
					clockStatus={
						currentEmployeeId
							? presence.getStatus(currentEmployeeId)
							: "unknown"
					}
				/>
				{isUploadingAvatar && (
					<div className="absolute inset-0 flex items-center justify-center rounded-full bg-black/50">
						<IconLoader2
							className="size-8 animate-spin text-white"
							aria-hidden="true"
						/>
					</div>
				)}
				{avatarImage && (
					<button
						type="button"
						onClick={removeAvatar}
						disabled={isUploadingAvatar || isSubmitting || removeAvatarPending}
						aria-label={t("settings.profile.removePicture", "Remove Picture")}
						className="absolute right-0 top-0 rounded-full bg-destructive p-1.5 text-white shadow-lg ring-2 ring-background transition-transform hover:scale-110 focus-visible:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50"
					>
						{removeAvatarPending ? (
							<IconLoader2
								className="size-3.5 animate-spin"
								aria-hidden="true"
							/>
						) : (
							<IconTrash className="size-3.5 text-white" aria-hidden="true" />
						)}
					</button>
				)}
				<button
					type="button"
					onClick={() => inputRef.current?.click()}
					disabled={isUploadingAvatar}
					aria-label={t("settings.profile.changePicture", "Change Picture")}
					className="absolute bottom-0 right-0 rounded-full bg-primary p-2 text-primary-foreground shadow-lg ring-2 ring-background transition-transform hover:scale-110 focus-visible:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50"
				>
					<IconCamera className="size-4" aria-hidden="true" />
				</button>
			</div>

			<div className="min-w-0 max-w-md flex-1 space-y-4">
				<form.Field
					name="firstName"
					validators={{
						onBlur: ({ value }) => validateFirstName(value),
						onChangeListenTo: ["lastName"],
						onChange: ({ value }) => validateFirstName(value),
						onSubmit: ({ value }) => validateFirstName(value),
					}}
				>
					{(field) => {
						const hasError = fieldHasError(field);
						return (
							<TFormItem>
								<TFormLabel hasError={hasError}>
									{t("settings.profile.firstName", "First Name")}
								</TFormLabel>
								<TFormControl hasError={hasError}>
									<Input
										name="firstName"
										autoComplete="given-name"
										value={field.state.value}
										onChange={(event) => field.handleChange(event.target.value)}
										onBlur={field.handleBlur}
										placeholder={t(
											"settings.profile.firstNamePlaceholder",
											"Ada…",
										)}
									/>
								</TFormControl>
								<TFormMessage field={field} />
							</TFormItem>
						);
					}}
				</form.Field>

				<form.Field
					name="lastName"
					validators={{
						onBlur: ({ value }) => validateLastName(value),
						onChangeListenTo: ["firstName"],
						onChange: ({ value }) => validateLastName(value),
						onSubmit: ({ value }) => validateLastName(value),
					}}
				>
					{(field) => {
						const hasError = fieldHasError(field);
						return (
							<TFormItem>
								<TFormLabel hasError={hasError}>
									{t("settings.profile.lastName", "Last Name")}
								</TFormLabel>
								<TFormControl hasError={hasError}>
									<Input
										name="lastName"
										autoComplete="family-name"
										value={field.state.value}
										onChange={(event) => field.handleChange(event.target.value)}
										onBlur={field.handleBlur}
										placeholder={t(
											"settings.profile.lastNamePlaceholder",
											"Lovelace…",
										)}
									/>
								</TFormControl>
								<TFormMessage field={field} />
							</TFormItem>
						);
					}}
				</form.Field>
			</div>
		</div>
	);
}

function ProfileGenderField({
	form,
	isSubmitting,
	selectedGender,
	t,
}: {
	form: ProfileFormApi;
	isSubmitting: boolean;
	selectedGender: ProfileFormValues["gender"];
	t: TranslationFunction;
}) {
	const options = [
		{
			value: "male",
			label: t("settings.profile.gender.male", "Male"),
			icon: IconGenderMale,
		},
		{
			value: "female",
			label: t("settings.profile.gender.female", "Female"),
			icon: IconGenderFemale,
		},
		{
			value: "other",
			label: t("settings.profile.gender.other", "Other"),
			icon: IconGenderBigender,
		},
	] as const;

	const groupRef = useRef<HTMLDivElement>(null);
	const clearSelection = () => {
		form.setFieldValue("gender", "");
		// The clear button disappears with the selection; keep focus in the group.
		requestAnimationFrame(() => {
			groupRef.current?.querySelector<HTMLElement>('[role="radio"]')?.focus();
		});
	};

	return (
		<div className="space-y-2">
			<div className="flex min-h-8 items-center justify-between gap-3">
				<Label id="gender-label">{t("settings.profile.gender.label", "Gender")}</Label>
				{selectedGender ? (
					<Button
						type="button"
						variant="link"
						size="sm"
						className="h-auto px-0"
						onClick={clearSelection}
						disabled={isSubmitting}
					>
						{t("settings.profile.gender.clear", "Clear selection")}
					</Button>
				) : null}
			</div>
			<RadioGroup
				ref={groupRef}
				aria-labelledby="gender-label"
				value={selectedGender}
				onValueChange={(value) => {
					if (isGenderValue(value)) form.setFieldValue("gender", value);
				}}
				disabled={isSubmitting}
				className="grid grid-cols-3 gap-3"
			>
				{options.map((option) => {
					const Icon = option.icon;
					return (
						<label
							key={option.value}
							className="relative flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-border bg-background p-4 transition-[border-color,background-color] hover:border-primary/50 has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2 has-data-checked:border-primary has-data-checked:bg-primary/5 has-data-checked:text-primary has-data-disabled:cursor-not-allowed has-data-disabled:opacity-60"
						>
							<RadioGroupItem
								value={option.value}
								className="absolute top-2 right-2 focus-visible:ring-0"
							/>
							<Icon className="size-6" aria-hidden="true" />
							<span className="text-sm font-medium">{option.label}</span>
						</label>
					);
				})}
			</RadioGroup>
		</div>
	);
}

const GENDER_VALUES = ["male", "female", "other"] as const;

function isGenderValue(
	value: string,
): value is (typeof GENDER_VALUES)[number] {
	return (GENDER_VALUES as readonly string[]).includes(value);
}

function ProfilePronounsField({
	form,
	isSubmitting,
	t,
}: {
	form: ProfileFormApi;
	isSubmitting: boolean;
	t: TranslationFunction;
}) {
	return (
		<form.Field
			name="pronouns"
			validators={{
				onBlur: ({ value }) => validatePronouns(value, t),
				onChange: ({ value }) => validatePronouns(value, t),
				onSubmit: ({ value }) => validatePronouns(value, t),
			}}
		>
			{(field) => {
				const value = field.state.value;
				const isPreset = PRONOUN_PRESETS.includes(
					value as (typeof PRONOUN_PRESETS)[number],
				);
				const selectValue = isPreset ? value : "";
				const hasError = fieldHasError(field);
				const label = t("settings.profile.pronouns", "Pronouns");
				const customLabel = t(
					"settings.profile.pronouns.custom",
					"Custom pronouns",
				);

				return (
					<TFormItem className="max-w-md">
						<div
							className={
								hasError
									? "text-sm font-medium text-destructive"
									: "text-sm font-medium"
							}
						>
							{label}
						</div>
						<Select
							value={selectValue}
							disabled={isSubmitting}
							onValueChange={(nextValue) =>
								field.handleChange(
									nextValue === CUSTOM_PRONOUN_VALUE ? "" : nextValue,
								)
							}
						>
							<TFormControl hasError={hasError}>
								<SelectTrigger
									aria-label={t("common.fieldPresets", "{label} presets", {
										label,
									})}
								>
									<SelectValue
										placeholder={t(
											"settings.profile.pronouns.placeholder",
											"Select pronouns",
										)}
									/>
								</SelectTrigger>
							</TFormControl>
							<SelectContent>
								<SelectItem value="she/her">she/her</SelectItem>
								<SelectItem value="he/him">he/him</SelectItem>
								<SelectItem value="they/them">they/them</SelectItem>
								<SelectItem value={CUSTOM_PRONOUN_VALUE}>{customLabel}</SelectItem>
							</SelectContent>
						</Select>
						<div className="space-y-2">
							<Label
								htmlFor="pronouns-custom"
								className="text-xs text-muted-foreground"
							>
								{customLabel}
							</Label>
							<Input
								id="pronouns-custom"
								name="pronouns"
								autoComplete="off"
								value={value}
								onChange={(event) => field.handleChange(event.target.value)}
								onBlur={field.handleBlur}
								placeholder={t(
									"settings.profile.pronouns.customPlaceholder",
									"e.g., xe/xem…",
								)}
								disabled={isSubmitting}
							/>
						</div>
						<TFormMessage field={field} />
					</TFormItem>
				);
			}}
		</form.Field>
	);
}

function ProfileBirthdayField({
	form,
	selectedBirthday,
	t,
	today,
}: {
	form: ProfileFormApi;
	selectedBirthday: Date | null;
	t: TranslationFunction;
	today: Date;
}) {
	const locale = useFormattingLocale();
	return (
		<div className="max-w-md space-y-2">
			<Label htmlFor="birthday">{t("settings.profile.birthday.label", "Birthday")}</Label>
			<Popover>
				<PopoverTrigger asChild>
					<Button
						id="birthday"
						variant="outline"
						className={cn(
							"w-full justify-start text-left font-normal",
							!selectedBirthday && "text-muted-foreground",
						)}
					>
						<IconCalendar className="mr-2 size-4" aria-hidden="true" />
						{selectedBirthday ? (
							formatBirthdayDate(selectedBirthday, locale)
						) : (
							<span>{t("settings.profile.birthday.placeholder", "Pick your birthday")}</span>
						)}
					</Button>
				</PopoverTrigger>
				<PopoverContent className="w-auto p-0" align="start">
					<Calendar
						mode="single"
						selected={selectedBirthday || undefined}
						onSelect={(date) => form.setFieldValue("birthday", date || null)}
						disabled={(date) => date > today}
						autoFocus
						captionLayout="dropdown"
						startMonth={BIRTHDAY_START_MONTH}
						endMonth={today}
						defaultMonth={selectedBirthday || BIRTHDAY_DEFAULT_MONTH}
					/>
				</PopoverContent>
			</Popover>
			<p className="text-muted-foreground text-sm">
				{t(
					"settings.profile.birthday.hint",
					"Your birthday helps us celebrate with you",
				)}
			</p>
		</div>
	);
}

function ProfileImprovementPreference({
	form,
	isSubmitting,
	t,
}: {
	form: ProfileFormApi;
	isSubmitting: boolean;
	t: TranslationFunction;
}) {
	return (
		<form.Field name="helpImproveProduct">
			{(field) => (
				<div className="rounded-lg border bg-muted/30 p-4">
					<div className="flex items-start justify-between gap-4">
						<div className="space-y-1">
							<Label htmlFor="profile-help-improve-product" className="leading-snug">
								{t(
									"settings.profile.helpImproveProduct",
									"Help us improve this app",
								)}
							</Label>
							<p className="text-sm text-muted-foreground">
								{t(
									"settings.profile.helpImproveProductDescription",
									"Share usage insights so we can make Z8 more reliable and useful.",
								)}
							</p>
						</div>
						<Switch
							id="profile-help-improve-product"
							checked={field.state.value}
							onCheckedChange={field.handleChange}
							disabled={isSubmitting}
							aria-label={t(
								"settings.profile.helpImproveProduct",
								"Help us improve this app",
							)}
						/>
					</div>
				</div>
			)}
		</form.Field>
	);
}

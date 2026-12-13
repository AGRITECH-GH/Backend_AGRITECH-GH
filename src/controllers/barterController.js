import prisma from '../config/prisma.js'
import { OutOfStockError, returnStock, takeStock } from '../utils/listingStock.js'
import { clampPaging } from '../utils/pagination.js'
import { createNotification } from './notificationController.js'
import { IMAGES_MAIN_FIRST } from '../utils/listingQuery.js'
import { discardUploads } from '../utils/uploads.js'

const MAX_BARTER_IMAGES = 3
const BARTER_STATUSES = new Set(['PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED'])

const PERSON_FIELDS = { id: true, fullName: true, profilePhotoUrl: true }

const LISTING_FIELDS = {
    id: true,
    title: true,
    unit: true,
    quantityAvailable: true,
    location: true,
    images: {
        select: { id: true, imageUrl: true, isPrimary: true, sortOrder: true },
        orderBy: IMAGES_MAIN_FIRST,
        take: 1
    }
}

/** What an accepted trade takes from each side. Older requests may not say how much. */
const listTradedStock = (request) =>
    [
        { listingId: request.targetListingId, quantity: request.requestedQuantity },
        { listingId: request.offeredListingId, quantity: request.offeredQuantity }
    ].filter(({ listingId, quantity }) => listingId && quantity !== null)

/** Why the user can't offer this listing, or null when they can. */
const describeOfferedListingProblem = (listing, quantity, userId) => {
    if (!listing || listing.status === 'REMOVED') {
        return { status: 404, message: 'Offered listing not found' }
    }
    if (listing.sellerId !== userId) {
        return { status: 403, message: 'You can only offer your own listings' }
    }
    if (listing.status !== 'ACTIVE') {
        return { status: 400, message: 'The listing you offer must be active' }
    }
    if (quantity !== null && quantity > Number(listing.quantityAvailable)) {
        return { status: 400, message: `You only have ${listing.quantityAvailable} ${listing.unit} of this listing` }
    }
    return null
}

export const createBarterRequest = async (req, res) => {
    try {
        const { targetListingId, offeredListingId, offeredDescription, offeredQuantity, message } = req.body
        const requestedQuantity = Number(req.body.requestedQuantity)

        if (!targetListingId) {
            return res.status(400).json({ message: 'targetListingId is required' })
        }

        if (!offeredListingId && !offeredDescription) {
            return res.status(400).json({ message: 'Either offeredListingId or offeredDescription is required' })
        }

        const isQuantityGiven = ![undefined, null, ''].includes(offeredQuantity)
        const quantity = isQuantityGiven ? Number(offeredQuantity) : null
        if (isQuantityGiven && !(Number.isFinite(quantity) && quantity > 0)) {
            return res.status(400).json({ message: 'offeredQuantity must be greater than 0' })
        }

        if (offeredListingId && quantity === null) {
            return res.status(400).json({ message: 'offeredQuantity is required when you offer a listing' })
        }
        if (!(requestedQuantity > 0)) {
            return res.status(400).json({ message: 'requestedQuantity must be greater than 0' })
        }

        const targetListing = await prisma.listing.findUnique({ where: { id: targetListingId } })

        if (!targetListing) {
            return res.status(404).json({ message: 'Target listing not found' })
        }

        if (targetListing.status !== 'ACTIVE') {
            return res.status(400).json({ message: 'This listing is no longer available' })
        }

        if (targetListing.sellerId === req.user.id) {
            return res.status(400).json({ message: 'You cannot barter with your own listing' })
        }

        if (requestedQuantity > Number(targetListing.quantityAvailable)) {
            return res.status(400).json({ message: `Only ${targetListing.quantityAvailable} ${targetListing.unit} available` })
        }

        if (offeredListingId) {
            const offeredListing = await prisma.listing.findUnique({ where: { id: offeredListingId } })
            const problem = describeOfferedListingProblem(offeredListing, quantity, req.user.id)
            if (problem) {
                return res.status(problem.status).json({ message: problem.message })
            }
        }

        const openRequest = await prisma.barterRequest.findFirst({
            where: { targetListingId, requesterId: req.user.id, status: 'PENDING' },
            select: { id: true }
        })
        if (openRequest) {
            return res.status(409).json({ message: 'You already have an open offer for this listing' })
        }

        const barterRequest = await prisma.barterRequest.create({
            data: {
                targetListingId,
                offeredListingId: offeredListingId ?? null,
                offeredDescription,
                offeredQuantity: quantity,
                requestedQuantity,
                message,
                requesterId: req.user.id
            },
            include: {
                requester: { select: { id: true, fullName: true } },
                targetListing: { select: { id: true, title: true } },
                offeredListing: { select: { id: true, title: true } }
            }
        })

        return res.status(201).json({ message: 'Barter request sent', barterRequest })
    } catch (error) {
        console.error('Create barter error:', error)
        return res.status(500).json({ message: 'Internal server error' })
    }
}

export const getMyBarterRequests = async (req, res) => {
    try {
        const { status } = req.query

        const filters = {
            OR: [
                { requesterId: req.user.id },
                { targetListing: { sellerId: req.user.id } }
            ]
        }

        if (status) {
            const normalizedStatus = String(status).trim().toUpperCase()
            if (!BARTER_STATUSES.has(normalizedStatus)) {
                return res.status(400).json({ message: 'Unknown barter status' })
            }
            filters.status = normalizedStatus
        }

        const { page, limit } = clampPaging(req.query.page, req.query.limit)
        const total = await prisma.barterRequest.count({ where: filters })
        const barterRequests = await prisma.barterRequest.findMany({
            where: filters,
            include: {
                requester: { select: PERSON_FIELDS },
                targetListing: { select: { ...LISTING_FIELDS, seller: { select: PERSON_FIELDS } } },
                offeredListing: { select: LISTING_FIELDS },
                images: { select: { id: true, imageUrl: true } }
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            skip: (page - 1) * limit,
            take: limit
        })

        return res.status(200).json({
            barterRequests,
            pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) }
        })
    } catch (error) {
        console.error('Get barter requests error:', error)
        return res.status(500).json({ message: 'Internal server error' })
    }
}

export const updateBarterStatus = async (req, res) => {
    try {
        const { id } = req.params
        const { status } = req.body

        if (!status) {
            return res.status(400).json({ message: 'Status is required' })
        }

        const validStatuses = ['ACCEPTED', 'REJECTED', 'CANCELLED']
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ message: `Status must be one of: ${validStatuses.join(', ')}` })
        }

        const barterRequest = await prisma.barterRequest.findUnique({
            where: { id },
            include: { targetListing: true }
        })

        if (!barterRequest) {
            return res.status(404).json({ message: 'Barter request not found' })
        }

        const isSeller = barterRequest.targetListing.sellerId === req.user.id
        const isRequester = barterRequest.requesterId === req.user.id

        const isAccepted = barterRequest.status === 'ACCEPTED'
        // Either side can call off an accepted trade; before that it's the requester's to withdraw
        const mayCancel = isRequester || (isSeller && isAccepted)
        if (status === 'CANCELLED' && !mayCancel) {
            return res.status(403).json({ message: 'Only the requester can cancel a barter request' })
        }

        if ((status === 'ACCEPTED' || status === 'REJECTED') && !isSeller) {
            return res.status(403).json({ message: 'Only the listing owner can accept or reject a barter request' })
        }

        if (barterRequest.status !== 'PENDING' && !(isAccepted && status === 'CANCELLED')) {
            return res.status(400).json({ message: 'This barter request has already been resolved' })
        }

        const updated = await prisma.$transaction(async (tx) => {
            // Claims the change, so two answers at once can't both move stock
            const { count } = await tx.barterRequest.updateMany({
                where: { id, status: barterRequest.status },
                data: {
                    status,
                    agreedAt: status === 'ACCEPTED' ? new Date() : null,
                    stockReservedAt: status === 'ACCEPTED' ? new Date() : null
                }
            })
            if (count === 0) return null

            for (const { listingId, quantity } of listTradedStock(barterRequest)) {
                if (status === 'ACCEPTED') await takeStock(tx, listingId, quantity)
                if (status === 'CANCELLED' && barterRequest.stockReservedAt) {
                    await returnStock(tx, listingId, quantity)
                }
            }

            return tx.barterRequest.findUnique({
                where: { id },
                include: {
                    requester: { select: { id: true, fullName: true } },
                    targetListing: { select: { id: true, title: true } }
                }
            })
        })

        if (!updated) {
            return res.status(409).json({ message: 'This barter request was just changed. Refresh and try again.' })
        }

        if (isAccepted) {
            await createNotification({
                userId: isRequester ? barterRequest.targetListing.sellerId : barterRequest.requesterId,
                type: 'BARTER',
                title: 'A trade was called off',
                message: `The trade for "${updated.targetListing.title}" was cancelled. Your stock is back on sale.`,
                referenceId: id
            }).catch((error) => console.error('Barter notification failed:', error))
        }

        return res.status(200).json({ message: `Barter request ${status.toLowerCase()}`, barterRequest: updated })
    } catch (error) {
        if (error instanceof OutOfStockError) {
            return res.status(409).json({ message: "There isn't enough stock left on both sides for this trade" })
        }
        console.error('Update barter error:', error)
        return res.status(500).json({ message: 'Internal server error' })
    }
}

/** Stops an upload before its photos are stored, unless the caller made this request. */
export const requireBarterRequester = async (req, res, next) => {
    const barterRequest = await prisma.barterRequest.findUnique({
        where: { id: req.params.id },
        select: { requesterId: true }
    })

    if (!barterRequest) {
        return res.status(404).json({ message: 'Barter request not found' })
    }

    if (barterRequest.requesterId !== req.user.id) {
        return res.status(403).json({ message: 'You can only upload images to your own barter requests' })
    }

    return next()
}

export const uploadBarterImages = async (req, res) => {
    const files = req.files ?? []

    try {
        const { id } = req.params

        if (files.length === 0) {
            return res.status(400).json({ message: 'No images uploaded' })
        }

        const existingCount = await prisma.barterImage.count({ where: { barterRequestId: id } })
        if (existingCount + files.length > MAX_BARTER_IMAGES) {
            await discardUploads(files)
            return res.status(400).json({ message: `A barter request can have at most ${MAX_BARTER_IMAGES} photos` })
        }

        const images = await prisma.$transaction(
            files.map((file) =>
                prisma.barterImage.create({
                    data: { imageUrl: file.path, barterRequestId: id }
                })
            )
        )

        return res.status(201).json({ message: 'Images uploaded successfully', images })
    } catch (error) {
        console.error('Upload barter images error:', error)
        return res.status(500).json({ message: 'Internal server error' })
    }
}
